// Service worker: detection, job state, routing between popup and offscreen
// document, offscreen lifecycle, downloads. No segment bytes pass through it.
// All listeners are registered synchronously at startup (MV3 requirement).

import { browser, type Browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import { isPlaylistResponse, isSubtitleResponse } from "../lib/detect";
import { sanitizeFilename } from "../lib/filename";
import { errorMessage } from "../lib/guards";
import { replayableHeaders, type HttpHeader } from "../lib/headers";
import { describePlaylist } from "../lib/hls/inspect";
import { normalizeUriPrefix, uriPrefixProblem } from "../lib/hls/prefix";
import { fetchText, withRetry } from "../lib/net/retry";
import { isActivePhase, type JobSpec } from "../messages/job";
import { isOffscreenEvent, type OffscreenEvent } from "../messages/offscreen";
import {
  isPopupRequest,
  type InspectResult,
  type SourceResult,
  type PopupRequest,
  type StartResult,
  type StartSpec,
  type TabState,
} from "../messages/popup";
import {
  removeStaleRules,
  setJobHeaders,
  withPlaylistHeaders,
} from "../sw/headers";
import {
  closeOffscreen,
  ensureOffscreen,
  hasOffscreen,
  sendToOffscreen,
} from "../sw/offscreen";
import {
  addDetected,
  clearDetected,
  enqueue,
  getDetected,
  getJob,
  getPendingDownload,
  getSettings,
  serial,
  setJob,
  setPendingDownload,
} from "../sw/state";

const INSPECT_POLICY = { maxAttempts: 2, backoffMs: [500], timeoutMs: 15_000 };

/**
 * Request headers seen by onSendHeaders, by request id, until
 * onHeadersReceived shows whether the response is a playlist. In memory:
 * both events of one request arrive within the same service worker life.
 */
const sentHeaders = new Map<string, HttpHeader[]>();
const MAX_SENT_HEADERS = 500;

function rememberHeaders(requestId: string, headers: HttpHeader[]): void {
  sentHeaders.delete(requestId);
  sentHeaders.set(requestId, headers);
  // Requests that fail before their response never reach onHeadersReceived.
  for (const old of sentHeaders.keys()) {
    if (sentHeaders.size <= MAX_SENT_HEADERS) {
      break;
    }
    sentHeaders.delete(old);
  }
}

function takeHeaders(requestId: string): HttpHeader[] {
  const headers = sentHeaders.get(requestId) ?? [];
  sentHeaders.delete(requestId);
  return headers;
}

async function getTabState(tabId: number | null): Promise<TabState> {
  let job = await getJob();
  if (job !== null && isActivePhase(job.phase) && !(await hasOffscreen())) {
    // The offscreen document is gone (crash, extension reload): the job is lost.
    job = {
      phase: "failed",
      jobId: job.jobId,
      filename: job.filename,
      reason: "the job was interrupted",
      failures: [],
    };
    await setJob(job);
  }
  return {
    detected: tabId === null ? [] : await getDetected(tabId),
    subtitles: tabId === null ? [] : await getDetected(tabId, "subtitles"),
    job,
    settings: await getSettings(),
  };
}

/**
 * Fetches a playlist's text for the popup, with one retry, sending the
 * page's request headers.
 */
function fetchPlaylist(url: string, headers: HttpHeader[]): Promise<string> {
  return withPlaylistHeaders(url, headers, () =>
    withRetry(
      (signal) => fetchText(url, signal, INSPECT_POLICY.timeoutMs),
      INSPECT_POLICY,
      new AbortController().signal,
    ),
  );
}

async function inspect(
  url: string,
  headers: HttpHeader[],
): Promise<InspectResult> {
  try {
    const text = await fetchPlaylist(url, headers);
    return describePlaylist(text, url);
  } catch (e) {
    return { kind: "error", url, reason: errorMessage(e) };
  }
}

async function source(
  url: string,
  headers: HttpHeader[],
): Promise<SourceResult> {
  try {
    const text = await fetchPlaylist(url, headers);
    return { ok: true, url, text };
  } catch (e) {
    return { ok: false, url, reason: errorMessage(e) };
  }
}

/** At most this many subtitle tracks per job. */
const MAX_SUBTITLES = 20;

/** Why the subtitle URLs cannot be used, or null if they can. */
function subtitleUrlsProblem(urls: readonly string[]): string | null {
  if (urls.length > MAX_SUBTITLES) {
    return `at most ${String(MAX_SUBTITLES)} subtitle files can be added`;
  }
  for (const u of urls) {
    let protocol = "";
    try {
      protocol = new URL(u).protocol;
    } catch {
      // stays empty
    }
    if (protocol !== "http:" && protocol !== "https:") {
      return `not an http(s) subtitle URL: ${u}`;
    }
  }
  return null;
}

async function start(input: StartSpec): Promise<StartResult> {
  const job = await getJob();
  if (job !== null && isActivePhase(job.phase)) {
    return { ok: false, reason: "a job is running" };
  }
  const { headers, ...rest } = input;
  const uriPrefix = normalizeUriPrefix(input.uriPrefix);
  const subtitleUrls = [...new Set(input.subtitleUrls)];
  const problem =
    (uriPrefix === null ? null : uriPrefixProblem(uriPrefix)) ??
    subtitleUrlsProblem(subtitleUrls);
  if (problem !== null) {
    return { ok: false, reason: problem };
  }
  const spec: JobSpec = {
    ...rest,
    uriPrefix,
    subtitleUrls,
    filename: sanitizeFilename(input.filename),
    jobId: crypto.randomUUID(),
  };
  const { jobId, filename } = spec;
  await setJob({ phase: "starting", jobId, filename });
  try {
    await setJobHeaders(headers);
    await ensureOffscreen();
    await sendToOffscreen({ target: "offscreen", type: "startJob", spec });
  } catch (e) {
    const reason = `could not start the job: ${errorMessage(e)}`;
    await setJob({ phase: "failed", jobId, filename, reason, failures: [] });
    await closeOffscreen().catch(() => undefined);
    return { ok: false, reason };
  }
  return { ok: true, jobId };
}

async function cancel(jobId: string): Promise<{ ok: boolean }> {
  const job = await getJob();
  if (job?.jobId !== jobId || !isActivePhase(job.phase)) {
    return { ok: false };
  }
  if (job.phase === "saving") {
    const pending = await getPendingDownload();
    if (pending?.jobId === jobId) {
      // onChanged then reports USER_CANCELED, which marks the job cancelled
      await browser.downloads.cancel(pending.downloadId);
    }
    return { ok: true };
  }
  if (await hasOffscreen()) {
    await sendToOffscreen({ target: "offscreen", type: "cancelJob", jobId });
  } else {
    await setJob({ phase: "cancelled", jobId, filename: job.filename });
  }
  return { ok: true };
}

async function dismiss(jobId: string): Promise<{ ok: boolean }> {
  const job = await getJob();
  if (job?.jobId !== jobId || isActivePhase(job.phase)) {
    return { ok: false };
  }
  await setJob(null);
  return { ok: true };
}

function handlePopup(req: PopupRequest): Promise<unknown> {
  switch (req.type) {
    case "getTabState":
      return serial(() => getTabState(req.tabId));
    case "inspect":
      return inspect(req.url, req.headers);
    case "source":
      return source(req.url, req.headers);
    case "start":
      return serial(() => start(req.spec));
    case "cancel":
      return serial(() => cancel(req.jobId));
    case "dismiss":
      return serial(() => dismiss(req.jobId));
  }
}

async function finishOffscreen(jobId: string): Promise<void> {
  await sendToOffscreen({
    target: "offscreen",
    type: "releaseOutput",
    jobId,
  }).catch(() => undefined);
  await closeOffscreen();
}

async function handleOffscreen(ev: OffscreenEvent): Promise<void> {
  const job = await getJob();
  if (job?.jobId !== ev.jobId || !isActivePhase(job.phase)) {
    if (ev.type === "output") {
      await finishOffscreen(ev.jobId); // stale job: free its blob
    }
    return;
  }
  const { jobId, filename } = job;
  switch (ev.type) {
    case "progress":
      if (job.phase !== "saving") {
        await setJob({
          phase: "fetching",
          jobId,
          filename,
          done: ev.done,
          total: ev.total,
          bytes: ev.bytes,
        });
      }
      return;
    case "output":
      await setJob({ phase: "saving", jobId, filename });
      try {
        const downloadId = await browser.downloads.download({
          url: ev.blobUrl,
          filename: ev.filename,
          conflictAction: "uniquify",
          saveAs: false,
        });
        await setPendingDownload({ downloadId, jobId });
      } catch (e) {
        await setJob({
          phase: "failed",
          jobId,
          filename,
          reason: `the download could not start: ${errorMessage(e)}`,
          failures: [],
        });
        await finishOffscreen(jobId);
      }
      return;
    case "failed":
      await setJob({
        phase: "failed",
        jobId,
        filename,
        reason: ev.reason,
        failures: ev.failures,
      });
      await closeOffscreen();
      return;
    case "cancelled":
      await setJob({ phase: "cancelled", jobId, filename });
      await closeOffscreen();
      return;
  }
}

async function onDownloadChanged(
  delta: Browser.downloads.DownloadDelta,
): Promise<void> {
  const state = delta.state?.current;
  if (state !== "complete" && state !== "interrupted") {
    return;
  }
  const pending = await getPendingDownload();
  if (pending?.downloadId !== delta.id) {
    return;
  }
  await setPendingDownload(null);
  const job = await getJob();
  if (job?.jobId === pending.jobId) {
    const { jobId, filename } = job;
    const error = delta.error?.current;
    if (state === "complete") {
      await setJob({ phase: "done", jobId, filename, downloadId: delta.id });
    } else if (error === "USER_CANCELED") {
      await setJob({ phase: "cancelled", jobId, filename });
    } else {
      await setJob({
        phase: "failed",
        jobId,
        filename,
        reason: `the download was interrupted (${error ?? "unknown error"})`,
        failures: [],
      });
    }
  }
  await finishOffscreen(pending.jobId);
}

export default defineBackground(() => {
  browser.runtime.onMessage.addListener(
    (msg: unknown, _sender, sendResponse: (response: unknown) => void) => {
      if (isPopupRequest(msg)) {
        handlePopup(msg).then(sendResponse, (e: unknown) => {
          sendResponse({ ok: false, reason: errorMessage(e) });
        });
        return true; // keeps the channel open for the async response
      }
      if (isOffscreenEvent(msg)) {
        enqueue(() => handleOffscreen(msg));
      }
      return false;
    },
  );

  browser.downloads.onChanged.addListener((delta) => {
    enqueue(() => onDownloadChanged(delta));
  });

  // A session rule outlives the service worker; a job rule must not
  // outlive its job.
  enqueue(async () => {
    const job = await getJob();
    await removeStaleRules(job !== null && isActivePhase(job.phase));
  });

  // The page's request headers, so the extension can send the same ones.
  // extraHeaders: Origin, Referer and Cookie are hidden without it.
  browser.webRequest.onSendHeaders.addListener(
    (details) => {
      if (details.tabId >= 0 && details.type !== "main_frame") {
        rememberHeaders(
          details.requestId,
          replayableHeaders(details.requestHeaders),
        );
      }
    },
    { urls: ["<all_urls>"], types: ["xmlhttprequest", "media", "other"] },
    ["requestHeaders", "extraHeaders"],
  );

  // Detection (plan 3.2). The filter matches every host we have permission
  // for, which is all of them while host_permissions is <all_urls> (D3).
  browser.webRequest.onHeadersReceived.addListener(
    (details) => {
      const { tabId } = details;
      if (tabId < 0) {
        return; // page service workers and the extension's own fetches
      }
      if (details.type === "main_frame") {
        enqueue(() => clearDetected(tabId));
        return;
      }
      const headers = takeHeaders(details.requestId);
      if (isPlaylistResponse(details)) {
        enqueue(() => addDetected(tabId, details.url, headers));
      } else if (isSubtitleResponse(details)) {
        enqueue(() => addDetected(tabId, details.url, headers, "subtitles"));
      }
    },
    {
      urls: ["<all_urls>"],
      types: ["main_frame", "xmlhttprequest", "media", "other"],
    },
    ["responseHeaders"],
  );

  browser.tabs.onRemoved.addListener((tabId) => {
    enqueue(() => clearDetected(tabId));
  });
});
