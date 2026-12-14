// Service worker state. Nothing that matters is kept in memory: the service
// worker is stopped after ~30 s idle, so state lives in storage.session
// (survives SW restarts, not browser restarts). Settings live in
// storage.local. Every read is `unknown` until a guard accepts it.

import { browser } from "wxt/browser";
import { isInteger, isRecord, isString } from "../lib/guards";
import type { HttpHeader } from "../lib/headers";
import {
  DEFAULT_CONCURRENCY,
  isActivePhase,
  isJobStatus,
  type JobStatus,
} from "../messages/job";
import {
  isDetectedPlaylist,
  isSettings,
  type DetectedKind,
  type DetectedPlaylist,
  type PopupEvent,
  SETTINGS_KEY,
  type Settings,
} from "../messages/popup";
import { clearJobHeaders } from "./headers";

const JOB = "job";
const PENDING_DOWNLOAD = "pendingDownload";
const MAX_DETECTED = 50;
/** Playlists keep the original key; subtitle files get their own. */
const tabKey = (tabId: number, kind: DetectedKind = "playlists"): string =>
  kind === "playlists" ? `tab:${String(tabId)}` : `subs:${String(tabId)}`;

let queue: Promise<unknown> = Promise.resolve();

/**
 * Runs state changes one at a time, in call order, so read-modify-write
 * updates from concurrent events do not overwrite each other.
 */
export function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch((e: unknown) => {
    console.error("m3u8dl: state update failed", e);
  });
  return run;
}

/** serial() for event handlers nobody awaits; failures are logged there. */
export function enqueue(fn: () => Promise<unknown>): void {
  serial(fn).catch(() => undefined);
}

export function broadcast(event: PopupEvent): void {
  // Rejects when no popup is open; that is expected.
  browser.runtime.sendMessage(event).catch(() => undefined);
}

async function read(area: "session" | "local", key: string): Promise<unknown> {
  const items = await browser.storage[area].get(key);
  return items[key];
}

export async function getJob(): Promise<JobStatus | null> {
  const value = await read("session", JOB);
  return isJobStatus(value) ? value : null;
}

function badgeText(status: JobStatus | null): string {
  switch (status?.phase) {
    case "starting":
    case "saving":
      return "...";
    case "fetching":
      return status.total > 0
        ? `${String(Math.floor((status.done / status.total) * 100))}%`
        : "...";
    case "failed":
      return "!";
    default:
      return "";
  }
}

export async function setJob(status: JobStatus | null): Promise<void> {
  if (status === null) {
    await browser.storage.session.remove(JOB);
  } else {
    await browser.storage.session.set({ [JOB]: status });
  }
  broadcast({ target: "popup", type: "job", status });
  if (status === null || !isActivePhase(status.phase)) {
    await clearJobHeaders();
  }
  await browser.action.setBadgeText({ text: badgeText(status) });
  if (status?.phase === "failed") {
    await browser.action.setBadgeBackgroundColor({ color: "#b00020" });
  } else if (status !== null && isActivePhase(status.phase)) {
    await browser.action.setBadgeBackgroundColor({ color: "#1a73e8" });
  }
}

export interface PendingDownload {
  downloadId: number;
  jobId: string;
}

function isPendingDownload(x: unknown): x is PendingDownload {
  return isRecord(x) && isInteger(x.downloadId) && isString(x.jobId);
}

export async function getPendingDownload(): Promise<PendingDownload | null> {
  const value = await read("session", PENDING_DOWNLOAD);
  return isPendingDownload(value) ? value : null;
}

export async function setPendingDownload(
  p: PendingDownload | null,
): Promise<void> {
  if (p === null) {
    await browser.storage.session.remove(PENDING_DOWNLOAD);
  } else {
    await browser.storage.session.set({ [PENDING_DOWNLOAD]: p });
  }
}

export async function getDetected(
  tabId: number,
  kind: DetectedKind = "playlists",
): Promise<DetectedPlaylist[]> {
  const value = await read("session", tabKey(tabId, kind));
  return Array.isArray(value) ? value.filter(isDetectedPlaylist) : [];
}

function broadcastDetected(
  tabId: number,
  kind: DetectedKind,
  list: DetectedPlaylist[],
): void {
  broadcast(
    kind === "playlists"
      ? { target: "popup", type: "detected", tabId, detected: list }
      : { target: "popup", type: "subtitles", tabId, subtitles: list },
  );
}

/**
 * Adds a playlist or subtitle file; one seen again keeps its place and gets
 * the new headers.
 */
export async function addDetected(
  tabId: number,
  url: string,
  headers: HttpHeader[],
  kind: DetectedKind = "playlists",
): Promise<void> {
  const list = await getDetected(tabId, kind);
  const next = list.some((d) => d.url === url)
    ? list.map((d) => (d.url === url ? { ...d, headers } : d))
    : [...list, { url, firstSeen: Date.now(), headers }].slice(-MAX_DETECTED);
  await browser.storage.session.set({ [tabKey(tabId, kind)]: next });
  broadcastDetected(tabId, kind, next);
}

/** Forgets a tab's playlists and subtitle files. */
export async function clearDetected(tabId: number): Promise<void> {
  for (const kind of ["playlists", "subtitles"] as const) {
    const key = tabKey(tabId, kind);
    const items = await browser.storage.session.get(key);
    if (key in items) {
      await browser.storage.session.remove(key);
      broadcastDetected(tabId, kind, []);
    }
  }
}

export async function getSettings(): Promise<Settings> {
  const value = await read("local", SETTINGS_KEY);
  return isSettings(value) ? value : { concurrency: DEFAULT_CONCURRENCY };
}
