// Channels 3 and 4: service worker -> offscreen document (commands) and
// offscreen document -> service worker (events). Both travel over
// runtime.sendMessage, which every extension context receives, so each message
// names its `target`.

import {
  isArrayOf,
  isInteger,
  isNumber,
  isRecord,
  isString,
} from "../lib/guards";
import {
  isJobSpec,
  isSegmentFailure,
  type JobId,
  type JobSpec,
  type SegmentFailure,
} from "./job";

export type OffscreenCommand =
  | { target: "offscreen"; type: "startJob"; spec: JobSpec }
  | { target: "offscreen"; type: "cancelJob"; jobId: JobId }
  /** Revoke the blob URL once the download has finished. */
  | { target: "offscreen"; type: "releaseOutput"; jobId: JobId };

export type OffscreenEvent =
  | {
      target: "sw";
      type: "progress";
      jobId: JobId;
      done: number;
      total: number;
      bytes: number;
    }
  | {
      target: "sw";
      type: "output";
      jobId: JobId;
      blobUrl: string;
      filename: string;
    }
  | {
      target: "sw";
      type: "failed";
      jobId: JobId;
      reason: string;
      failures: SegmentFailure[];
    }
  | { target: "sw"; type: "cancelled"; jobId: JobId };

export function isOffscreenCommand(x: unknown): x is OffscreenCommand {
  if (!isRecord(x) || x.target !== "offscreen") {
    return false;
  }
  switch (x.type) {
    case "startJob":
      return isJobSpec(x.spec);
    case "cancelJob":
    case "releaseOutput":
      return isString(x.jobId);
    default:
      return false;
  }
}

export function isOffscreenEvent(x: unknown): x is OffscreenEvent {
  if (!isRecord(x) || x.target !== "sw" || !isString(x.jobId)) {
    return false;
  }
  switch (x.type) {
    case "progress":
      return isInteger(x.done) && isInteger(x.total) && isNumber(x.bytes);
    case "output":
      return isString(x.blobUrl) && isString(x.filename);
    case "failed":
      return isString(x.reason) && isArrayOf(x.failures, isSegmentFailure);
    case "cancelled":
      return true;
    default:
      return false;
  }
}
