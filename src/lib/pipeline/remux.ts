// The conversion step, done as urls.fsx does it: every segment is saved under
// a local name, a copy of the playlist is pointed at those names, and ffmpeg
// remuxes the copy with the script's arguments. The offscreen document runs
// this through ffmpeg.wasm; the Node tests run it through the system ffmpeg.
//
// Beyond urls.fsx: fMP4/CMAF init sections (#EXT-X-MAP) are downloaded and
// renamed too, byte ranges are fetched into their own files, a separate
// audio rendition becomes a second playlist copy and a second ffmpeg input,
// and chosen WebVTT subtitle files become further inputs, converted to MP4's
// text track format (mov_text). Without them, the call is urls.fsx's.

import { ivFor } from "../crypto/aes128";
import type { Aes128Key, ByteRange, MediaPlaylist } from "../hls/types";

/** The playlist copies ffmpeg reads (urls.fsx: `<name>-local.m3u8`). */
export const LOCAL_PLAYLIST = "index-local.m3u8";
export const AUDIO_PLAYLIST = "audio-local.m3u8";
export const OUTPUT_FILE = "output.mp4";

/** urls.fsx's m3u8ToMp4 arguments, unchanged. */
export const FFMPEG_ARGS: readonly string[] = [
  "-hide_banner",
  "-loglevel",
  "warning",
  "-stats",
  "-y",
  "-protocol_whitelist",
  "file,crypto,data",
  "-i",
  LOCAL_PLAYLIST,
  "-map",
  "0:v:0",
  "-map",
  "0:a:0",
  "-c",
  "copy",
  "-bsf:a",
  "aac_adtstoasc",
  "-movflags",
  "+faststart",
  OUTPUT_FILE,
];

/** A subtitle file given to ffmpeg as an input of its own. */
export interface SubtitleInput {
  /** Local file name, as the download stored it. */
  name: string;
  /** Shown by players as the track's name. */
  title: string;
}

/**
 * FFMPEG_ARGS, unchanged when there is neither separate audio nor subtitles.
 * With a separate audio playlist: the audio copy is a second input and the
 * audio is taken from it. With subtitles: each file is one more input whose
 * first subtitle stream is mapped, converted to mov_text (the only text
 * format the MP4 muxer takes; video and audio are still copied) and named
 * with its title (MP4 keeps it as the handler name, which players show;
 * it drops a `title` tag). Cue times are kept as the file has them.
 */
export function ffmpegArgs(
  separateAudio: boolean,
  subtitles: readonly SubtitleInput[] = [],
): readonly string[] {
  if (!separateAudio && subtitles.length === 0) {
    return FFMPEG_ARGS;
  }
  const firstSubtitleInput = separateAudio ? 2 : 1;
  const args: string[] = [];
  for (const a of FFMPEG_ARGS) {
    if (a === OUTPUT_FILE) {
      subtitles.forEach((s, k) => {
        args.push(`-metadata:s:s:${String(k)}`, `handler_name=${s.title}`);
      });
    }
    args.push(separateAudio && a === "0:a:0" ? "1:a:0" : a);
    if (a === LOCAL_PLAYLIST) {
      if (separateAudio) {
        args.push("-i", AUDIO_PLAYLIST);
      }
      for (const s of subtitles) {
        args.push("-i", s.name);
      }
    } else if (a === "0:a:0") {
      subtitles.forEach((_, k) => {
        args.push("-map", `${String(firstSubtitleInput + k)}:s:0`);
      });
    } else if (a === "copy" && subtitles.length > 0) {
      args.push("-c:s", "mov_text");
    }
  }
  return args;
}

/**
 * `args` with each `-i <playlist>` read from `inDir` and the output written
 * to `outDir`, since the worker keeps inputs and output in
 * separate mounts. Nothing else changes.
 */
export function rootArgs(
  args: readonly string[],
  output: string,
  inDir: string,
  outDir: string,
): string[] {
  return args.map((a, i) => {
    if (args[i - 1] === "-i") {
      return `${inDir}/${a}`;
    }
    return i === args.length - 1 && a === output ? `${outDir}/${a}` : a;
  });
}

/** What a downloaded file must look like (see sniff.ts). */
export type Container = "ts" | "mp4" | "audio" | "vtt";

/** One file the job downloads and hands to the remuxer. */
export interface Download {
  /** Local file name, as the playlist copy refers to it. */
  name: string;
  /** For people: "video segment 12", "audio init section 1". */
  label: string;
  url: string;
  range: ByteRange | null;
  key: Aes128Key | null;
  /** Set when `key` is. */
  iv: Uint8Array<ArrayBuffer> | null;
  container: Container;
  track: Track | "subtitles";
  kind: "init" | "segment";
}

/** A media playlist's track. */
export type Track = "video" | "audio";

export interface TrackPlan {
  downloads: Download[];
  /** The playlist copy pointing at the downloads' names. */
  playlist: string;
}

/** Packed-audio segment extensions (RFC 8216 3.4) that are kept as they are. */
const AUDIO_EXTENSIONS = ["aac", "mp3", "ac3", "ec3"];

function extensionOf(url: string): string {
  const name = new URL(url).pathname.split("/").at(-1) ?? "";
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
}

/**
 * The downloads for one media playlist and the copy of its text that points
 * at them. Video segments keep urls.fsx's `segment_<n>.ts` names (1-based);
 * the copy drops #EXT-X-KEY (segments are decrypted on download) and
 * #EXT-X-BYTERANGE (each range becomes its own file), and points #EXT-X-MAP
 * at the downloaded init section. Throws if `text` and `media` disagree.
 */
export function planTrack(
  text: string,
  media: MediaPlaylist,
  track: Track,
): TrackPlan {
  const prefix = track === "video" ? "segment" : "audio";
  const mapPrefix = track === "video" ? "init" : "audio_init";
  const downloads: Download[] = [];

  const mapNames = media.maps.map((m, k) => {
    const name = `${mapPrefix}_${String(k + 1)}.mp4`;
    const key = m.key.method === "AES-128" ? m.key : null;
    if (key !== null && key.iv === null) {
      throw new Error("an encrypted #EXT-X-MAP has no IV");
    }
    downloads.push({
      name,
      label: `${track} init section ${String(k + 1)}`,
      url: m.url,
      range: m.range,
      key,
      iv: key?.iv ?? null,
      container: "mp4",
      track,
      kind: "init",
    });
    return name;
  });

  const segmentNames = media.segments.map((s) => {
    const n = String(s.index + 1);
    const ext = extensionOf(s.url);
    let container: Container = "ts";
    let name = `${prefix}_${n}.ts`;
    if (s.map !== null) {
      container = "mp4";
      name = `${prefix}_${n}.m4s`;
    } else if (AUDIO_EXTENSIONS.includes(ext)) {
      container = "audio";
      name = `${prefix}_${n}.${ext}`;
    }
    const key = s.key.method === "AES-128" ? s.key : null;
    downloads.push({
      name,
      label: `${track} segment ${n}`,
      url: s.url,
      range: s.range,
      key,
      iv: key === null ? null : ivFor(s, key),
      container,
      track,
      kind: "segment",
    });
    return name;
  });

  let seg = 0;
  let map = 0;
  const out: string[] = [];
  for (const line of text.split(/\r?\n|\r/)) {
    const t = line.trim();
    if (t.startsWith("#EXT-X-KEY") || t.startsWith("#EXT-X-BYTERANGE")) {
      continue;
    }
    if (t.startsWith("#EXT-X-MAP:")) {
      const name = mapNames[map++];
      if (name === undefined) {
        throw new Error("playlist has more #EXT-X-MAP tags than parsed");
      }
      out.push(`#EXT-X-MAP:URI="${name}"`);
      continue;
    }
    if (t === "" || t.startsWith("#")) {
      out.push(line);
      continue;
    }
    const name = segmentNames[seg++];
    if (name === undefined) {
      throw new Error("playlist has more segment lines than parsed");
    }
    out.push(name);
  }
  if (seg !== segmentNames.length || map !== mapNames.length) {
    throw new Error(
      `playlist copy has ${String(seg)} segments and ${String(map)} maps, ` +
        `expected ${String(segmentNames.length)} and ${String(mapNames.length)}`,
    );
  }
  return { downloads, playlist: out.join("\n") };
}

/** The track name for a subtitle URL: its file name without `.vtt`. */
export function subtitleTitle(url: string, k: number): string {
  let name = "";
  try {
    name = new URL(url).pathname.split("/").at(-1) ?? "";
    name = decodeURIComponent(name);
  } catch {
    // keep what there is
  }
  name = name.replace(/\.vtt$/i, "").trim();
  return name === "" ? `Subtitles ${String(k + 1)}` : name;
}

/**
 * The downloads and ffmpeg inputs for subtitle files, in the given order:
 * `subtitles_<k>.vtt` (1-based), each fetched whole and checked to be WebVTT.
 */
export function planSubtitles(urls: readonly string[]): {
  downloads: Download[];
  inputs: SubtitleInput[];
} {
  const downloads: Download[] = [];
  const inputs: SubtitleInput[] = [];
  urls.forEach((url, k) => {
    const n = String(k + 1);
    const name = `subtitles_${n}.vtt`;
    downloads.push({
      name,
      label: `subtitles ${n}`,
      url,
      range: null,
      key: null,
      iv: null,
      container: "vtt",
      track: "subtitles",
      kind: "segment",
    });
    inputs.push({ name, title: subtitleTitle(url, k) });
  });
  return { downloads, inputs };
}

/** A text file for the remuxer, e.g. a playlist copy. */
export interface TextFile {
  name: string;
  text: string;
}

/** Where the downloads go and where ffmpeg runs: ffmpeg.wasm, or a temp dir. */
export interface Remuxer {
  /** Stores one downloaded (and decrypted) file as `name`. */
  addFile(name: string, bytes: Uint8Array<ArrayBuffer>): Promise<void>;
  /**
   * Writes the playlist copies, runs ffmpeg with `args`, returns the MP4.
   * A Blob, not bytes: outputs can pass 2 GiB, more than one buffer can be
   * posted between threads.
   */
  remux(playlists: readonly TextFile[], args: readonly string[]): Promise<Blob>;
  /** Frees everything and stops a running ffmpeg. Safe to call twice. */
  dispose(): void;
}
