import {
  isArrayOf,
  isInteger,
  isNullOr,
  isNumber,
  isRecord,
  isString,
} from "../lib/guards";

export type JobId = string; // crypto.randomUUID()

export interface JobSpec {
  jobId: JobId;
  mediaPlaylistUrl: string;
  /**
   * A separate audio rendition's media playlist, given to ffmpeg as a second
   * input. Null when the audio is muxed into the video segments (urls.fsx).
   */
  audioPlaylistUrl: string | null;
  /**
   * Prepended to relative segment and #EXT-X-MAP URIs of both playlists
   * instead of resolving them against the playlist URL. Null: resolve
   * normally. Validated by the service worker (hls/prefix.ts).
   */
  uriPrefix: string | null;
  /**
   * WebVTT files to add as subtitle tracks, in this order. Absolute http(s)
   * URLs, fetched as they are (no prefix). Empty: urls.fsx's ffmpeg call.
   */
  subtitleUrls: string[];
  /** Already sanitized, ends in .mp4. */
  filename: string;
  concurrency: number;
  maxAttempts: number;
}

export interface SegmentFailure {
  /** 0-based position in the job's download list; -1 if not tied to one. */
  index: number;
  /** What failed, for people: "video segment 12", "audio init section". */
  label: string;
  url: string;
  error: string;
}

export type JobStatus =
  | { phase: "starting"; jobId: JobId; filename: string }
  | {
      phase: "fetching";
      jobId: JobId;
      filename: string;
      done: number;
      total: number;
      bytes: number;
    }
  | { phase: "saving"; jobId: JobId; filename: string }
  | { phase: "done"; jobId: JobId; filename: string; downloadId: number }
  | {
      phase: "failed";
      jobId: JobId;
      filename: string;
      reason: string;
      failures: SegmentFailure[];
    }
  | { phase: "cancelled"; jobId: JobId; filename: string };

export type JobPhase = JobStatus["phase"];

/** Phases in which a job still holds the offscreen document. */
export function isActivePhase(phase: JobPhase): boolean {
  return phase === "starting" || phase === "fetching" || phase === "saving";
}

export const MIN_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 16;
export const DEFAULT_CONCURRENCY = 6;
export const DEFAULT_MAX_ATTEMPTS = 3;

export function isJobSpec(x: unknown): x is JobSpec {
  return (
    isRecord(x) &&
    isString(x.jobId) &&
    isString(x.mediaPlaylistUrl) &&
    isNullOr(x.audioPlaylistUrl, isString) &&
    isNullOr(x.uriPrefix, isString) &&
    isArrayOf(x.subtitleUrls, isString) &&
    isString(x.filename) &&
    isInteger(x.concurrency) &&
    x.concurrency >= MIN_CONCURRENCY &&
    x.concurrency <= MAX_CONCURRENCY &&
    isInteger(x.maxAttempts) &&
    x.maxAttempts >= 1
  );
}

export function isSegmentFailure(x: unknown): x is SegmentFailure {
  return (
    isRecord(x) &&
    isInteger(x.index) &&
    isString(x.label) &&
    isString(x.url) &&
    isString(x.error)
  );
}

export function isJobStatus(x: unknown): x is JobStatus {
  if (!isRecord(x) || !isString(x.jobId) || !isString(x.filename)) {
    return false;
  }
  switch (x.phase) {
    case "starting":
    case "saving":
    case "cancelled":
      return true;
    case "fetching":
      return isInteger(x.done) && isInteger(x.total) && isNumber(x.bytes);
    case "done":
      return isInteger(x.downloadId);
    case "failed":
      return isString(x.reason) && isArrayOf(x.failures, isSegmentFailure);
    default:
      return false;
  }
}
