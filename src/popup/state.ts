// Popup state as signals. Components that read a signal's value re-render
// when it changes. The popup is a pure view (decision D8): all of this is
// rebuilt from the service worker on every open.

import { signal } from "@preact/signals";
import type { HttpHeader } from "../lib/headers";
import { DEFAULT_CONCURRENCY, type JobStatus } from "../messages/job";
import type {
  DetectedPlaylist,
  DetectedSubtitle,
  InspectResult,
  Settings,
} from "../messages/popup";

/** The playlist the user opened and the choices made for it. */
export interface Selection {
  /** Identifies one selection, so late async results for an old one drop. */
  token: number;
  url: string;
  info: InspectResult | null; // null while loading
  variantIndex: number | null;
  /** Index into the variant's separate audio renditions; null if muxed. */
  audioIndex: number | null;
  media: InspectResult | null; // the media playlist to download
  filename: string;
  /** Optional prefix for relative segment/#EXT-X-MAP URIs, as typed. */
  uriPrefix: string;
  /** Detected subtitle files ticked to be added; none by default. */
  subtitleUrls: string[];
  /** The page's request headers for the playlist; empty if pasted. */
  headers: HttpHeader[];
}

/** A playlist or subtitle file shown as text in the read-only viewer. */
export interface Source {
  kind: "playlist" | "subtitles";
  url: string;
  text: string | null; // null while loading
  error: string | null;
}

export const tabId = signal<number | null>(null);
export const tabTitle = signal<string | null>(null);
export const detected = signal<DetectedPlaylist[]>([]);
export const subtitles = signal<DetectedSubtitle[]>([]);
export const job = signal<JobStatus | null>(null);
export const settings = signal<Settings>({ concurrency: DEFAULT_CONCURRENCY });
export const selection = signal<Selection | null>(null);
export const source = signal<Source | null>(null);
export const error = signal<string | null>(null);
export const loaded = signal(false);

let nextToken = 1;

export function newToken(): number {
  return nextToken++;
}

/** Applies `patch` if `token` still names the current selection. */
export function patchSelection(
  token: number,
  patch: Partial<Omit<Selection, "token">>,
): boolean {
  const cur = selection.value;
  if (cur?.token !== token) {
    return false;
  }
  selection.value = { ...cur, ...patch };
  return true;
}
