// Disk space for a job's temporary files in OPFS (src/lib/pipeline/opfs.ts).
//
// A job keeps every segment and the finished MP4 there at once, about twice
// the video. Chrome then copies the
// MP4 into Downloads, which is not counted here. When the extension's OPFS
// storage runs out, Chrome throws a QuotaExceededError ("The operation failed
// because it would cause the application to exceed its storage quota.").
// This module estimates what a job needs, so it can stop early, and turns
// quota errors into a message that says what to do.

import type { Download } from "./remux";

/**
 * A lower bound on the job's total download size, in bytes: exact sizes where
 * known (finished downloads, byte ranges), plus, per track and kind, the
 * average of the finished ones times those still missing. A group with
 * nothing finished yet counts as 0, so the estimate never overshoots.
 */
export function estimateTotalBytes(
  downloads: readonly Download[],
  sizes: readonly (number | undefined)[],
): number {
  const groups = new Map<
    string,
    { done: number; bytes: number; left: number }
  >();
  let exact = 0;
  downloads.forEach((d, i) => {
    const size = sizes[i] ?? d.range?.length;
    const key = `${d.track}/${d.kind}`;
    const g = groups.get(key) ?? { done: 0, bytes: 0, left: 0 };
    if (size === undefined) {
      g.left++;
    } else {
      exact += size;
      if (sizes[i] !== undefined) {
        g.done++;
        g.bytes += size;
      }
    }
    groups.set(key, g);
  });
  let guessed = 0;
  for (const g of groups.values()) {
    if (g.done > 0) {
      guessed += (g.bytes / g.done) * g.left;
    }
  }
  return Math.round(exact + guessed);
}

/**
 * Bytes the job still has to put in OPFS: the remaining segments plus the
 * MP4, taken to be as large as the segments.
 */
export function bytesStillNeeded(
  totalBytes: number,
  writtenBytes: number,
): number {
  return Math.max(0, totalBytes - writtenBytes) + totalBytes;
}

/** "1.4 GB", "820 MB". */
export function formatBytes(n: number): string {
  const gb = n / 1e9;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${String(Math.ceil(n / 1e6))} MB`;
}

const QUOTA_TEXT = "exceed its storage quota";

/** A QuotaExceededError, or its message after crossing a worker boundary. */
export function isQuotaError(e: unknown): boolean {
  if (e instanceof DOMException && e.name === "QuotaExceededError") {
    return true;
  }
  const text = e instanceof Error ? e.message : String(e);
  return text.includes(QUOTA_TEXT) || text.includes("QuotaExceededError");
}

/** What the user sees when the temporary files do not fit. */
export function notEnoughSpaceMessage(
  needed: number | null,
  available: number | null,
): string {
  const amounts =
    needed !== null && available !== null
      ? ` It needs about ${formatBytes(needed)} more; ${formatBytes(available)} is available.`
      : "";
  return (
    "Not enough disk space for the extension's temporary files." +
    `${amounts} Free up disk space and try again. Nothing was saved.`
  );
}

/** Thrown when the space check fails; the job reports its message as is. */
export class NotEnoughSpaceError extends Error {
  constructor(needed: number | null, available: number | null) {
    super(notEnoughSpaceMessage(needed, available));
    this.name = "NotEnoughSpaceError";
  }
}
