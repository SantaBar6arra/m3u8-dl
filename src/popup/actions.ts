// Everything the popup does: talks to the service worker and updates state.
// Components call these; none of them touch the DOM.

import { browser } from "wxt/browser";
import { defaultFilename } from "../lib/filename";
import { errorMessage } from "../lib/guards";
import type { HttpHeader } from "../lib/headers";
import { normalizeUriPrefix, uriPrefixProblem } from "../lib/hls/prefix";
import {
  DEFAULT_MAX_ATTEMPTS,
  MAX_CONCURRENCY,
  MIN_CONCURRENCY,
} from "../messages/job";
import {
  isInspectResult,
  isOkResult,
  isPopupEvent,
  isSourceResult,
  isStartResult,
  isTabState,
  SETTINGS_KEY,
  type InspectResult,
} from "../messages/popup";
import { request } from "./api";
import {
  detected,
  error,
  job,
  loaded,
  newToken,
  patchSelection,
  selection,
  settings,
  source,
  tabId,
  tabTitle,
  type Selection,
} from "./state";

export function fail(e: unknown): void {
  error.value = errorMessage(e);
}

async function inspect(
  url: string,
  headers: HttpHeader[],
): Promise<InspectResult> {
  return request(
    { target: "sw", type: "inspect", url, headers },
    isInspectResult,
  );
}

/** The page's headers for a detected playlist; none for a pasted URL. */
function headersFor(url: string): HttpHeader[] {
  return detected.value.find((d) => d.url === url)?.headers ?? [];
}

/** Opens a playlist; a master playlist preselects its default variant. */
export async function selectPlaylist(url: string): Promise<void> {
  const token = newToken();
  const headers = headersFor(url);
  selection.value = {
    token,
    url,
    info: null,
    variantIndex: null,
    audioIndex: null,
    media: null,
    filename: defaultFilename(url, tabTitle.value),
    uriPrefix: "",
    headers,
  };
  source.value = null;
  error.value = null;
  const info = await inspect(url, headers);
  if (info.kind === "master") {
    if (!patchSelection(token, { info })) {
      return;
    }
    if (info.defaultIndex !== null) {
      await chooseVariant(token, info.defaultIndex);
    }
  } else {
    patchSelection(token, { info, media: info });
  }
}

export async function chooseVariant(
  token: number,
  index: number,
): Promise<void> {
  const sel = selection.value;
  if (sel?.token !== token || sel.info?.kind !== "master") {
    return;
  }
  const variant = sel.info.variants[index];
  if (variant === undefined) {
    return;
  }
  patchSelection(token, {
    variantIndex: index,
    audioIndex: variant.defaultAudio,
    media: null,
    filename: defaultFilename(variant.url, tabTitle.value),
  });
  // A variant is fetched like its master, with the master's headers.
  const media = await inspect(variant.url, sel.headers);
  if (selection.value?.variantIndex === index) {
    patchSelection(token, { media });
  }
}

export function closeSelection(): void {
  selection.value = null;
  error.value = null;
}

/** Shows a playlist's text in the read-only viewer. */
export async function viewSource(url: string): Promise<void> {
  const loading = { url, text: null, error: null };
  source.value = loading;
  error.value = null;
  const res = await request(
    { target: "sw", type: "source", url, headers: headersFor(url) },
    isSourceResult,
  );
  if (source.value !== loading) {
    return; // closed or reopened meanwhile
  }
  source.value = res.ok
    ? { url, text: res.text, error: null }
    : { url, text: null, error: res.reason };
}

export function closeSource(): void {
  source.value = null;
}

/** The chosen separate audio playlist, or null when audio is muxed in. */
function audioUrl(sel: Selection): string | null {
  if (sel.info?.kind !== "master" || sel.variantIndex === null) {
    return null;
  }
  const variant = sel.info.variants[sel.variantIndex];
  const i = sel.audioIndex;
  return i === null ? null : (variant?.audio[i]?.url ?? null);
}

export async function startJob(sel: Selection): Promise<void> {
  if (sel.media?.kind !== "media") {
    return;
  }
  const uriPrefix = normalizeUriPrefix(sel.uriPrefix);
  const problem = uriPrefix === null ? null : uriPrefixProblem(uriPrefix);
  if (problem !== null) {
    error.value = problem;
    return;
  }
  const result = await request(
    {
      target: "sw",
      type: "start",
      spec: {
        mediaPlaylistUrl: sel.media.url,
        audioPlaylistUrl: audioUrl(sel),
        uriPrefix,
        filename: sel.filename,
        concurrency: settings.value.concurrency,
        maxAttempts: DEFAULT_MAX_ATTEMPTS,
        headers: sel.headers,
      },
    },
    isStartResult,
  );
  if (!result.ok) {
    error.value = result.reason;
  }
}

export async function cancelJob(jobId: string): Promise<void> {
  await request({ target: "sw", type: "cancel", jobId }, isOkResult);
}

export async function dismissJob(jobId: string): Promise<void> {
  await request({ target: "sw", type: "dismiss", jobId }, isOkResult);
}

export async function saveConcurrency(value: number): Promise<void> {
  const concurrency = Math.min(
    MAX_CONCURRENCY,
    Math.max(MIN_CONCURRENCY, Math.round(value)),
  );
  settings.value = { concurrency };
  await browser.storage.local.set({ [SETTINGS_KEY]: settings.value });
}

// ---- startup and pushed updates ---------------------------------------------

/** Finds the tab and loads its state from the service worker. */
export async function loadTabState(): Promise<void> {
  // ?tabId=<n> lets the popup be opened as a page for debugging and tests.
  const override = new URLSearchParams(location.search).get("tabId");
  if (override !== null && /^\d+$/.test(override)) {
    tabId.value = Number(override);
  } else {
    const [tab] = await browser.tabs.query({
      active: true,
      currentWindow: true,
    });
    tabId.value = tab?.id ?? null;
    tabTitle.value = tab?.title ?? null;
  }
  const s = await request(
    { target: "sw", type: "getTabState", tabId: tabId.value },
    isTabState,
  );
  detected.value = s.detected;
  job.value = s.job;
  settings.value = s.settings;
  loaded.value = true;
}

/** Applies a pushed `PopupEvent` (channel 2); other messages are ignored. */
export function handlePushedMessage(msg: unknown): void {
  if (!isPopupEvent(msg)) {
    return;
  }
  if (msg.type === "job") {
    job.value = msg.status;
    if (msg.status === null) {
      selection.value = null;
    }
  } else if (msg.tabId === tabId.value) {
    detected.value = msg.detected;
  }
}
