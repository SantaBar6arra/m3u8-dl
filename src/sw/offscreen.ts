// Offscreen document lifecycle, owned by the service worker. At most one
// offscreen document exists per extension; `creating` stops two concurrent
// callers from both calling createDocument.

import { browser } from "wxt/browser";
import type { OffscreenCommand } from "../messages/offscreen";

const OFFSCREEN_PATH = "/offscreen.html";

let creating: Promise<void> | null = null;

export async function hasOffscreen(): Promise<boolean> {
  const contexts = await browser.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [browser.runtime.getURL(OFFSCREEN_PATH)],
  });
  return contexts.length > 0;
}

export async function ensureOffscreen(): Promise<void> {
  if (await hasOffscreen()) {
    return;
  }
  creating ??= browser.offscreen
    .createDocument({
      url: OFFSCREEN_PATH,
      reasons: ["WORKERS", "BLOBS"],
      justification:
        "Runs the HLS download job: fetches segments, remuxes them with " +
        "ffmpeg.wasm in a worker and builds the MP4 blob for downloads.",
    })
    .finally(() => {
      creating = null;
    });
  await creating;
}

export async function closeOffscreen(): Promise<void> {
  if (creating) {
    await creating;
  }
  if (await hasOffscreen()) {
    await browser.offscreen.closeDocument();
  }
}

export async function sendToOffscreen(cmd: OffscreenCommand): Promise<void> {
  await browser.runtime.sendMessage(cmd);
}
