// One download job: playlist(s) -> parallel fetch (+ AES-128) -> every file
// stored with the remuxer -> the urls.fsx ffmpeg call -> one MP4 Blob. All
// files or no output. A separate audio rendition, when chosen, is a second
// playlist whose files join the same download list, and so do the chosen
// subtitle files (a failed one fails the job too). Dependencies are injected so a Node test can run it
// with real HTTP and the system ffmpeg.

import type { JobSpec, SegmentFailure } from "../../messages/job";
import { decryptSegment, KeyCache } from "../crypto/aes128";
import { errorMessage } from "../guards";
import { unsupportedFeatures } from "../hls/check";
import { parsePlaylist } from "../hls/parse";
import type { ByteRange, MediaPlaylist } from "../hls/types";
import { runPool } from "../net/pool";
import {
  BadDataError,
  DEFAULT_BACKOFF_MS,
  DEFAULT_TIMEOUT_MS,
  withRetry,
  type RetryPolicy,
} from "../net/retry";
import {
  AUDIO_PLAYLIST,
  ffmpegArgs,
  LOCAL_PLAYLIST,
  planSubtitles,
  planTrack,
  type Download,
  type Remuxer,
  type TextFile,
  type Track,
} from "./remux";
import { looksLike } from "./sniff";
import {
  bytesStillNeeded,
  estimateTotalBytes,
  isQuotaError,
  NotEnoughSpaceError,
  notEnoughSpaceMessage,
} from "./space";

/** Segments of a track averaged before the space check trusts the estimate. */
const SPACE_CHECK_SAMPLES = 3;

export interface JobDeps {
  fetchBytes: (
    url: string,
    signal: AbortSignal,
    timeoutMs: number,
    range?: ByteRange | null,
  ) => Promise<Uint8Array<ArrayBuffer>>;
  fetchText: (
    url: string,
    signal: AbortSignal,
    timeoutMs: number,
  ) => Promise<string>;
  createRemuxer: () => Remuxer;
  /**
   * Free space for temporary files, in bytes (quota minus usage), or null if
   * unknown. Without it, no space check is made.
   */
  availableBytes?: () => Promise<number | null>;
  /** Defaults: spec.maxAttempts, 0.5 s / 2 s backoff, 30 s per attempt. */
  backoffMs?: readonly number[];
  timeoutMs?: number;
}

export interface JobProgress {
  done: number;
  total: number;
  bytes: number;
}

export type JobOutcome =
  | { kind: "output"; blob: Blob }
  | { kind: "failed"; reason: string; failures: SegmentFailure[] }
  | { kind: "cancelled" };

class JobFailure extends Error {
  readonly failures: SegmentFailure[];
  constructor(reason: string, failures: SegmentFailure[] = []) {
    super(reason);
    this.failures = failures;
  }
}

export class JobController {
  private readonly spec: JobSpec;
  private readonly deps: JobDeps;
  private readonly ctrl = new AbortController();
  private cancelled = false;
  private remuxer: Remuxer | null = null;

  constructor(spec: JobSpec, deps: JobDeps) {
    this.spec = spec;
    this.deps = deps;
  }

  cancel(): void {
    this.cancelled = true;
    this.ctrl.abort(new Error("cancelled"));
    // ffmpeg cannot be interrupted; disposing the remuxer stops it.
    this.remuxer?.dispose();
  }

  async run(progress: (p: JobProgress) => void): Promise<JobOutcome> {
    try {
      const video = await this.loadTrack(this.spec.mediaPlaylistUrl, "video");
      const audioUrl = this.spec.audioPlaylistUrl;
      const audio =
        audioUrl === null ? null : await this.loadTrack(audioUrl, "audio");
      const subtitles = planSubtitles(this.spec.subtitleUrls);
      const downloads = [
        ...video.downloads,
        ...(audio?.downloads ?? []),
        ...subtitles.downloads,
      ];
      const playlists: TextFile[] = [
        { name: LOCAL_PLAYLIST, text: video.playlist },
      ];
      if (audio !== null) {
        playlists.push({ name: AUDIO_PLAYLIST, text: audio.playlist });
      }
      const remuxer = this.deps.createRemuxer();
      this.remuxer = remuxer;
      const blob = await this.transfer(
        downloads,
        playlists,
        ffmpegArgs(audio !== null, subtitles.inputs),
        remuxer,
        progress,
      );
      return { kind: "output", blob };
    } catch (e) {
      if (this.cancelled) {
        return { kind: "cancelled" };
      }
      return e instanceof JobFailure
        ? { kind: "failed", reason: e.message, failures: e.failures }
        : { kind: "failed", reason: errorMessage(e), failures: [] };
    } finally {
      this.remuxer?.dispose();
      this.remuxer = null;
    }
  }

  private get policy(): RetryPolicy {
    return {
      maxAttempts: this.spec.maxAttempts,
      backoffMs: this.deps.backoffMs ?? DEFAULT_BACKOFF_MS,
      timeoutMs: this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    };
  }

  /** Loads, checks and plans one media playlist (video or audio). */
  private async loadTrack(
    url: string,
    track: Track,
  ): Promise<{ downloads: Download[]; playlist: string }> {
    const { timeoutMs } = this.policy;
    let text: string;
    try {
      text = await withRetry(
        (signal) => this.deps.fetchText(url, signal, timeoutMs),
        this.policy,
        this.ctrl.signal,
      );
    } catch (e) {
      const what = track === "video" ? "the playlist" : "the audio playlist";
      throw new JobFailure(`could not load ${what}: ${errorMessage(e)}`);
    }
    const parsed = parsePlaylist(text, url, this.spec.uriPrefix);
    if (!parsed.ok) {
      throw new JobFailure(`${track}: ${parsed.error}`);
    }
    if (parsed.playlist.kind !== "media") {
      throw new JobFailure("this is a master playlist; pick a variant first");
    }
    const media: MediaPlaylist = parsed.playlist;
    // The playlist may have changed since it was inspected.
    const problems = unsupportedFeatures(media);
    if (problems.length > 0) {
      const text = problems.join("; ");
      throw new JobFailure(track === "video" ? text : `audio: ${text}`);
    }
    try {
      return planTrack(text, media, track);
    } catch (e) {
      throw new JobFailure(`${track}: ${errorMessage(e)}`);
    }
  }

  private async fetchOne(
    d: Download,
    keys: KeyCache,
    signal: AbortSignal,
  ): Promise<Uint8Array<ArrayBuffer>> {
    const { timeoutMs } = this.policy;
    let data = await this.deps.fetchBytes(d.url, signal, timeoutMs, d.range);
    if (d.key !== null && d.iv !== null) {
      const cryptoKey = await keys.get(d.key.uri, signal);
      data = await decryptSegment(data, cryptoKey, d.iv);
    }
    if (!looksLike(d.container, data)) {
      const what = {
        ts: "MPEG-TS",
        mp4: "MP4",
        audio: "audio",
        vtt: "WebVTT",
      }[d.container];
      throw new BadDataError(
        `not ${what} data (${String(data.byteLength)} bytes)`,
      );
    }
    return data;
  }

  private async transfer(
    downloads: readonly Download[],
    playlists: readonly TextFile[],
    args: readonly string[],
    remuxer: Remuxer,
    progress: (p: JobProgress) => void,
  ): Promise<Blob> {
    const total = downloads.length;
    const { timeoutMs } = this.policy;
    const keys = new KeyCache((url, signal) =>
      this.deps.fetchBytes(url, signal, timeoutMs),
    );
    let done = 0;
    let bytes = 0;
    progress({ done, total, bytes });

    // Space check: before anything is downloaded (exact for byte ranges), and
    // again once a few segments show how large they are. Refuses only when
    // even the lower-bound estimate does not fit.
    const sizes: (number | undefined)[] = [];
    const checkSpace = async (): Promise<void> => {
      const available = (await this.deps.availableBytes?.()) ?? null;
      if (available === null) {
        return;
      }
      const estimate = estimateTotalBytes(downloads, sizes);
      const needed = bytesStillNeeded(estimate, bytes);
      if (needed > available) {
        throw new NotEnoughSpaceError(needed, available);
      }
    };
    try {
      await checkSpace();
    } catch (e) {
      throw new JobFailure(errorMessage(e));
    }
    let samples = 0;

    const concurrency = this.spec.concurrency;
    const result = await runPool({
      count: total,
      concurrency,
      window: concurrency * 2,
      signal: this.ctrl.signal,
      task: (index, signal) => {
        const d = downloads[index];
        if (d === undefined) {
          return Promise.reject(new Error(`no download ${String(index)}`));
        }
        return withRetry((s) => this.fetchOne(d, keys, s), this.policy, signal);
      },
      onReady: async (index, data) => {
        const size = data.byteLength;
        const name = downloads[index]?.name;
        if (name === undefined) {
          throw new Error(`no download ${String(index)}`);
        }
        await remuxer.addFile(name, data);
        done++;
        bytes += size;
        sizes[index] = size;
        progress({ done, total, bytes });
        const d = downloads[index];
        if (
          d?.kind === "segment" &&
          d.track !== "subtitles" &&
          ++samples === SPACE_CHECK_SAMPLES
        ) {
          await checkSpace();
        }
      },
    });

    if (!result.ok) {
      if (result.cancelled) {
        throw new Error("cancelled");
      }
      // Out of space is one problem, not a list of failed segments.
      const space = result.failures.find(
        (f) =>
          f.error.startsWith("Not enough disk space") || isQuotaError(f.error),
      );
      if (space !== undefined) {
        throw new JobFailure(
          isQuotaError(space.error)
            ? notEnoughSpaceMessage(null, null)
            : space.error,
        );
      }
      const failures = result.failures.map((f) => ({
        index: f.index,
        label: downloads[f.index]?.label ?? `download ${String(f.index + 1)}`,
        url: downloads[f.index]?.url ?? "",
        error: f.error,
      }));
      const n = String(failures.length);
      throw new JobFailure(
        `${n} of ${String(total)} downloads failed; no file was written`,
        failures,
      );
    }
    if (this.cancelled) {
      throw new Error("cancelled");
    }
    try {
      return await remuxer.remux(playlists, args);
    } catch (e) {
      throw new JobFailure(
        isQuotaError(e) ? notEnoughSpaceMessage(null, null) : errorMessage(e),
      );
    }
  }
}
