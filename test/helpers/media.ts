// Test-only helpers: locate/generate fixtures and inspect MP4 files with
// ffprobe/ffmpeg. Everything that comes back from a child process is parsed
// as `unknown` and narrowed.

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { isArrayOf, isRecord, isString } from "../../src/lib/guards";

export const ROOT = path.resolve(import.meta.dirname, "../..");
export const FIXTURES = path.join(ROOT, "test/fixtures");

export function hasFfmpeg(): boolean {
  return (
    spawnSync("ffmpeg", ["-version"]).status === 0 &&
    spawnSync("ffprobe", ["-version"]).status === 0
  );
}

/** Generates the fixtures once if they are missing. */
export function ensureFixtures(): void {
  if (!existsSync(path.join(FIXTURES, "subs/en.vtt"))) {
    execFileSync(path.join(ROOT, "scripts/make-fixtures.sh"), {
      stdio: "inherit",
    });
  }
}

export interface StreamInfo {
  codecType: string;
  codecName: string;
  profile: string | null;
  frames: number;
}

export interface ProbeInfo {
  durationSec: number;
  streams: StreamInfo[];
}

function toStream(x: unknown): StreamInfo | null {
  if (!isRecord(x) || !isString(x.codec_type) || !isString(x.codec_name)) {
    return null;
  }
  const frames = Number(x.nb_read_frames ?? x.nb_read_packets ?? "0");
  return {
    codecType: x.codec_type,
    codecName: x.codec_name,
    profile: isString(x.profile) ? x.profile : null,
    frames: Number.isFinite(frames) ? frames : 0,
  };
}

export function probe(file: string): ProbeInfo {
  const out = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-count_frames",
      "-show_streams",
      "-show_format",
      "-of",
      "json",
      file,
    ],
    { encoding: "utf8" },
  );
  const json: unknown = JSON.parse(out);
  if (
    !isRecord(json) ||
    !isRecord(json.format) ||
    !isArrayOf(json.streams, isRecord)
  ) {
    throw new Error(`unexpected ffprobe output for ${file}`);
  }
  const streams = json.streams
    .map(toStream)
    .filter((s): s is StreamInfo => s !== null);
  return { durationSec: Number(json.format.duration), streams };
}

/** Subtitle track `k` of an MP4 as WebVTT text, via the system ffmpeg. */
export function subtitleText(file: string, k: number): string {
  return execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      file,
      "-map",
      `0:s:${String(k)}`,
      "-f",
      "webvtt",
      "-",
    ],
    { encoding: "utf8" },
  );
}

/** Each subtitle stream's name (the MP4 handler name), in stream order. */
export function subtitleTitles(file: string): string[] {
  const out = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "s",
      "-show_entries",
      "stream_tags=handler_name",
      "-of",
      "csv=p=0",
      file,
    ],
    { encoding: "utf8" },
  );
  return out.split("\n").filter((l) => l !== "");
}

/** stderr of a full decode; empty means ffmpeg found no errors. */
export function decodeErrors(file: string): string {
  const r = spawnSync(
    "ffmpeg",
    ["-v", "error", "-i", file, "-f", "null", "-"],
    {
      encoding: "utf8",
    },
  );
  return r.stderr.trim();
}

/** Hashes of every decoded video frame, in order (ffmpeg framemd5). */
export function videoFrameHashes(file: string): string[] {
  return frameHashes(file, "0:v:0");
}

/**
 * Every packet's stream, timestamps, duration and size, as one digest: equal
 * digests mean the same packets in the same order with the same timing.
 */
export function packetDigest(file: string): string {
  const out = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "packet=stream_index,pts,dts,duration,size",
      "-of",
      "csv=p=0",
      file,
    ],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  return createHash("md5").update(out).digest("hex");
}

/** Hashes of every decoded audio frame, in order. */
export function audioFrameHashes(file: string): string[] {
  return frameHashes(file, "0:a:0");
}

function frameHashes(file: string, stream: string): string[] {
  const out = execFileSync(
    "ffmpeg",
    ["-v", "error", "-i", file, "-map", stream, "-f", "framemd5", "-"],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return out
    .split("\n")
    .filter((l) => l !== "" && !l.startsWith("#"))
    .map((l) => l.split(",").at(-1)?.trim() ?? "");
}

/**
 * What urls.fsx does: ffmpeg stream copy of the first video + audio track,
 * straight from the original playlist. With `audioPlaylist`, the audio comes
 * from that second input instead.
 */
export function ffmpegRemux(
  playlist: string,
  outFile: string,
  audioPlaylist: string | null = null,
): void {
  const inputs = audioPlaylist === null ? [] : ["-i", audioPlaylist];
  execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-y",
      "-protocol_whitelist",
      "file,crypto,data",
      "-i",
      playlist,
      ...inputs,
      "-map",
      "0:v:0",
      "-map",
      audioPlaylist === null ? "0:a:0" : "1:a:0",
      "-c",
      "copy",
      "-bsf:a",
      "aac_adtstoasc",
      "-movflags",
      "+faststart",
      outFile,
    ],
    { stdio: "inherit" },
  );
}
