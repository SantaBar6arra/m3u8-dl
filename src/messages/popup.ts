// Channels 1 and 2: popup -> service worker (request/response) and service
// worker -> popup (pushed updates; the popup may be closed, so send errors
// are ignored).

import { isHttpHeader, type HttpHeader } from "../lib/headers";
import {
  isArrayOf,
  isBoolean,
  isInteger,
  isNullOr,
  isNumber,
  isRecord,
  isString,
} from "../lib/guards";
import {
  isJobStatus,
  MAX_CONCURRENCY,
  MIN_CONCURRENCY,
  type JobId,
  type JobSpec,
  type JobStatus,
} from "./job";

export interface DetectedPlaylist {
  url: string;
  firstSeen: number;
  /** The page's request headers for it, replayed on the job's requests. */
  headers: HttpHeader[];
}

/** A WebVTT file the tab loaded; same shape as a detected playlist. */
export type DetectedSubtitle = DetectedPlaylist;

/** What the service worker collects per tab. */
export type DetectedKind = "playlists" | "subtitles";

/** storage.local key of Settings; the popup writes it, the SW reads it. */
export const SETTINGS_KEY = "settings";

export interface Settings {
  concurrency: number;
}

export interface AudioOption {
  name: string;
  language: string | null;
  url: string;
}

export interface VariantInfo {
  url: string;
  bandwidth: number;
  resolution: string | null;
  codecs: string;
  /** Separate audio playlists to pair with it; empty if audio is muxed in. */
  audio: AudioOption[];
  defaultAudio: number | null;
}

export type InspectResult =
  | {
      kind: "media";
      url: string;
      segments: number;
      durationSec: number;
      encrypted: boolean;
      problems: string[];
    }
  | {
      kind: "master";
      url: string;
      variants: VariantInfo[];
      defaultIndex: number | null;
    }
  | { kind: "error"; url: string; reason: string };

/** A playlist's text as fetched, for the popup's read-only viewer. */
export type SourceResult =
  | { ok: true; url: string; text: string }
  | { ok: false; url: string; reason: string };

export interface TabState {
  detected: DetectedPlaylist[];
  subtitles: DetectedSubtitle[];
  job: JobStatus | null;
  settings: Settings;
}

export type StartSpec = Omit<JobSpec, "jobId"> & {
  /** Set on every request of the job (sw/headers.ts); may be empty. */
  headers: HttpHeader[];
};

export type StartResult =
  { ok: true; jobId: JobId } | { ok: false; reason: string };

export type PopupRequest =
  | { target: "sw"; type: "getTabState"; tabId: number | null }
  /** `headers` are replayed on the playlist request; may be empty. */
  | { target: "sw"; type: "inspect"; url: string; headers: HttpHeader[] }
  | { target: "sw"; type: "source"; url: string; headers: HttpHeader[] }
  | { target: "sw"; type: "start"; spec: StartSpec }
  | { target: "sw"; type: "cancel"; jobId: JobId }
  /** Clears a finished job's result from the popup. */
  | { target: "sw"; type: "dismiss"; jobId: JobId };

export type PopupEvent =
  | {
      target: "popup";
      type: "detected";
      tabId: number;
      detected: DetectedPlaylist[];
    }
  | {
      target: "popup";
      type: "subtitles";
      tabId: number;
      subtitles: DetectedSubtitle[];
    }
  | { target: "popup"; type: "job"; status: JobStatus | null };

export function isDetectedPlaylist(x: unknown): x is DetectedPlaylist {
  return (
    isRecord(x) &&
    isString(x.url) &&
    isNumber(x.firstSeen) &&
    isArrayOf(x.headers, isHttpHeader)
  );
}

export function isSettings(x: unknown): x is Settings {
  return (
    isRecord(x) &&
    isInteger(x.concurrency) &&
    x.concurrency >= MIN_CONCURRENCY &&
    x.concurrency <= MAX_CONCURRENCY
  );
}

function isStartSpec(x: unknown): x is StartSpec {
  return (
    isRecord(x) &&
    isString(x.mediaPlaylistUrl) &&
    isNullOr(x.audioPlaylistUrl, isString) &&
    isNullOr(x.uriPrefix, isString) &&
    isArrayOf(x.subtitleUrls, isString) &&
    isString(x.filename) &&
    isInteger(x.concurrency) &&
    x.concurrency >= MIN_CONCURRENCY &&
    x.concurrency <= MAX_CONCURRENCY &&
    isInteger(x.maxAttempts) &&
    x.maxAttempts >= 1 &&
    isArrayOf(x.headers, isHttpHeader)
  );
}

function isAudioOption(x: unknown): x is AudioOption {
  return (
    isRecord(x) &&
    isString(x.name) &&
    isNullOr(x.language, isString) &&
    isString(x.url)
  );
}

function isVariantInfo(x: unknown): x is VariantInfo {
  return (
    isRecord(x) &&
    isString(x.url) &&
    isNumber(x.bandwidth) &&
    isNullOr(x.resolution, isString) &&
    isString(x.codecs) &&
    isArrayOf(x.audio, isAudioOption) &&
    isNullOr(x.defaultAudio, isInteger)
  );
}

export function isInspectResult(x: unknown): x is InspectResult {
  if (!isRecord(x) || !isString(x.url)) {
    return false;
  }
  switch (x.kind) {
    case "media":
      return (
        isInteger(x.segments) &&
        isNumber(x.durationSec) &&
        isBoolean(x.encrypted) &&
        isArrayOf(x.problems, isString)
      );
    case "master":
      return (
        isArrayOf(x.variants, isVariantInfo) &&
        isNullOr(x.defaultIndex, isInteger)
      );
    case "error":
      return isString(x.reason);
    default:
      return false;
  }
}

export function isSourceResult(x: unknown): x is SourceResult {
  if (!isRecord(x) || !isString(x.url)) {
    return false;
  }
  return x.ok === true
    ? isString(x.text)
    : x.ok === false && isString(x.reason);
}

export function isTabState(x: unknown): x is TabState {
  return (
    isRecord(x) &&
    isArrayOf(x.detected, isDetectedPlaylist) &&
    isArrayOf(x.subtitles, isDetectedPlaylist) &&
    isNullOr(x.job, isJobStatus) &&
    isSettings(x.settings)
  );
}

export function isStartResult(x: unknown): x is StartResult {
  if (!isRecord(x)) {
    return false;
  }
  return x.ok === true
    ? isString(x.jobId)
    : x.ok === false && isString(x.reason);
}

export function isOkResult(x: unknown): x is { ok: boolean } {
  return isRecord(x) && isBoolean(x.ok);
}

export function isPopupRequest(x: unknown): x is PopupRequest {
  if (!isRecord(x) || x.target !== "sw") {
    return false;
  }
  switch (x.type) {
    case "getTabState":
      return isNullOr(x.tabId, isInteger);
    case "inspect":
    case "source":
      return isString(x.url) && isArrayOf(x.headers, isHttpHeader);
    case "start":
      return isStartSpec(x.spec);
    case "cancel":
    case "dismiss":
      return isString(x.jobId);
    default:
      return false;
  }
}

export function isPopupEvent(x: unknown): x is PopupEvent {
  if (!isRecord(x) || x.target !== "popup") {
    return false;
  }
  switch (x.type) {
    case "detected":
      return isInteger(x.tabId) && isArrayOf(x.detected, isDetectedPlaylist);
    case "subtitles":
      return isInteger(x.tabId) && isArrayOf(x.subtitles, isDetectedPlaylist);
    case "job":
      return isNullOr(x.status, isJobStatus);
    default:
      return false;
  }
}
