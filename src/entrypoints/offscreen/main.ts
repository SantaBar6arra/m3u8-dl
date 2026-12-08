// Offscreen document: hosts the job (and ffmpeg.wasm) so that it survives the
// popup closing and the service worker going idle. Only `runtime` is
// available here; storage, downloads and tabs are the service worker's job.

import { browser } from "wxt/browser";
import { fetchBytes, fetchText } from "../../lib/net/retry";
import { JobController } from "../../lib/pipeline/job";
import { createWasmRemuxer } from "./ffmpeg";
import {
  outputFileName,
  removeAll,
  removeOutput,
} from "../../lib/pipeline/opfs";
import type { JobSpec } from "../../messages/job";
import {
  isOffscreenCommand,
  type OffscreenEvent,
} from "../../messages/offscreen";

const PROGRESS_INTERVAL_MS = 250;

let current: { jobId: string; controller: JobController } | null = null;
const outputs = new Map<string, string>(); // jobId -> blob URL

function post(event: OffscreenEvent): void {
  browser.runtime.sendMessage(event).catch((e: unknown) => {
    console.warn("m3u8dl: message to service worker failed", e);
  });
}

// A separate function, because inside runJob TypeScript keeps `current`
// narrowed to the value assigned there, although other messages change it.
function clearCurrent(jobId: string): void {
  if (current?.jobId === jobId) {
    current = null;
  }
}

/**
 * Space left for OPFS. With the unlimitedStorage permission Chrome reports
 * the quota from free disk space, so this tracks the disk.
 */
async function availableBytes(): Promise<number | null> {
  const { quota, usage } = await navigator.storage.estimate();
  return quota === undefined || usage === undefined ? null : quota - usage;
}

async function runJob(spec: JobSpec): Promise<void> {
  const { jobId } = spec;
  // Work folders and outputs of jobs that crashed or were cancelled stay in
  // OPFS; drop them, keeping outputs still waiting for their download.
  await removeAll(outputs.size > 0);
  const controller = new JobController(spec, {
    fetchBytes,
    fetchText,
    createRemuxer: () => createWasmRemuxer(jobId),
    availableBytes,
  });
  current = { jobId, controller };
  let lastSent = 0;
  try {
    const outcome = await controller.run(({ done, total, bytes }) => {
      const now = Date.now();
      if (
        done === total ||
        done === 0 ||
        now - lastSent >= PROGRESS_INTERVAL_MS
      ) {
        lastSent = now;
        post({ target: "sw", type: "progress", jobId, done, total, bytes });
      }
    });
    switch (outcome.kind) {
      case "output": {
        const blobUrl = URL.createObjectURL(outcome.blob);
        outputs.set(jobId, blobUrl);
        post({
          target: "sw",
          type: "output",
          jobId,
          blobUrl,
          filename: spec.filename,
        });
        return;
      }
      case "failed":
        await removeOutput(outputFileName(jobId));
        post({
          target: "sw",
          type: "failed",
          jobId,
          reason: outcome.reason,
          failures: outcome.failures,
        });
        return;
      case "cancelled":
        await removeOutput(outputFileName(jobId));
        post({ target: "sw", type: "cancelled", jobId });
        return;
    }
  } finally {
    clearCurrent(jobId);
  }
}

browser.runtime.onMessage.addListener(
  (msg: unknown, _sender, sendResponse: (response: unknown) => void) => {
    if (!isOffscreenCommand(msg)) {
      return;
    }
    switch (msg.type) {
      case "startJob":
        if (current !== null) {
          post({
            target: "sw",
            type: "failed",
            jobId: msg.spec.jobId,
            reason: "a job is already running",
            failures: [],
          });
          return;
        }
        void runJob(msg.spec);
        return;
      case "cancelJob":
        if (current?.jobId === msg.jobId) {
          current.controller.cancel();
        }
        return;
      case "releaseOutput": {
        const url = outputs.get(msg.jobId);
        if (url !== undefined) {
          URL.revokeObjectURL(url);
          outputs.delete(msg.jobId);
        }
        // Reply only once the file is gone: the service worker closes this
        // document right after, which would cut the removal short.
        void removeOutput(outputFileName(msg.jobId)).finally(() => {
          sendResponse(true);
        });
        return true; // keeps the channel open for the async response
      }
    }
  },
);
