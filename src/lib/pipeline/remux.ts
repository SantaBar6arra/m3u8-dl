// The conversion step, done as urls.fsx does it: every segment is saved under
// a local name, a copy of the playlist is pointed at those names, and ffmpeg
// remuxes the copy with the script's arguments. The offscreen document runs
// this through ffmpeg.wasm; the Node tests run it through the system ffmpeg.
//
// Beyond urls.fsx: fMP4/CMAF init sections (#EXT-X-MAP) are downloaded and
// renamed too, byte ranges are fetched into their own files, and a separate
// audio rendition becomes a second playlist copy and a second ffmpeg input.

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

/**
 * FFMPEG_ARGS, or with a separate audio playlist: the same call with the
 * audio copy as a second input and the audio taken from it.
 */
export function ffmpegArgs(separateAudio: boolean): readonly string[] {
  if (!separateAudio) {
    return FFMPEG_ARGS;
  }
  const args: string[] = [];
  for (const a of FFMPEG_ARGS) {
    args.push(a === "0:a:0" ? "1:a:0" : a);
    if (a === LOCAL_PLAYLIST) {
      args.push("-i", AUDIO_PLAYLIST);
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
export type Container = "ts" | "mp4" | "audio";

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
  track: Track;
  kind: "init" | "segment";
}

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
