// Network helpers with per-attempt timeouts and bounded retries.

import { errorMessage } from "../guards";
import type { ByteRange } from "../hls/types";

export interface RetryPolicy {
  maxAttempts: number;
  /** Delay before attempt 2, 3, ...; the last entry repeats. */
  backoffMs: readonly number[];
  timeoutMs: number;
}

export const DEFAULT_BACKOFF_MS: readonly number[] = [500, 2000];
export const DEFAULT_TIMEOUT_MS = 30_000;

export class HttpError extends Error {
  readonly status: number;
  readonly url: string;
  constructor(status: number, url: string) {
    super(`HTTP ${String(status)}`);
    this.name = "HttpError";
    this.status = status;
    this.url = url;
  }
}

/** Data arrived but is not what was expected; worth another attempt. */
export class BadDataError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadDataError";
  }
}

/** A failure that another attempt cannot fix (e.g. a key of the wrong size). */
export class FatalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FatalError";
  }
}

/**
 * Network errors, timeouts, bad data and HTTP 408/429/5xx are retried.
 * 401/403/404/410 and other 4xx will not heal, so the user hears fast.
 */
export function isRetryable(e: unknown): boolean {
  if (e instanceof HttpError) {
    return e.status === 408 || e.status === 429 || e.status >= 500;
  }
  return !(e instanceof FatalError);
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(
        signal.reason instanceof Error ? signal.reason : new Error("aborted"),
      );
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(
        signal.reason instanceof Error ? signal.reason : new Error("aborted"),
      );
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Runs `fn` up to `policy.maxAttempts` times. Gives up at once when `signal`
 * is aborted or the error is not retryable. The final error's message says
 * how many attempts were made.
 */
export async function withRetry<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  policy: RetryPolicy,
  signal: AbortSignal,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn(signal);
    } catch (e) {
      if (signal.aborted) {
        throw e;
      }
      if (!isRetryable(e) || attempt >= policy.maxAttempts) {
        const note =
          attempt === 1 ? "" : ` (after ${String(attempt)} attempts)`;
        throw new Error(`${errorMessage(e)}${note}`, { cause: e });
      }
      const delay =
        policy.backoffMs[Math.min(attempt - 1, policy.backoffMs.length - 1)] ??
        0;
      await sleep(delay, signal);
    }
  }
}

async function fetchChecked(
  url: string,
  signal: AbortSignal,
  timeoutMs: number,
  range: ByteRange | null = null,
): Promise<Response> {
  const headers = new Headers();
  if (range !== null) {
    const last = range.offset + range.length - 1;
    headers.set("Range", `bytes=${String(range.offset)}-${String(last)}`);
  }
  const res = await fetch(url, {
    credentials: "include",
    cache: "no-store",
    headers,
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
  });
  if (!res.ok) {
    throw new HttpError(res.status, url);
  }
  return res;
}

/**
 * GET with the site's cookies; throws HttpError on a non-2xx status. With a
 * `range` (#EXT-X-BYTERANGE), asks for just those bytes; a server that
 * ignores Range and sends the whole file (200) is sliced instead.
 */
export async function fetchBytes(
  url: string,
  signal: AbortSignal,
  timeoutMs: number,
  range: ByteRange | null = null,
): Promise<Uint8Array<ArrayBuffer>> {
  const res = await fetchChecked(url, signal, timeoutMs, range);
  const body = new Uint8Array(await res.arrayBuffer());
  if (range === null) {
    return body;
  }
  const bytes =
    res.status === 206
      ? body
      : body.slice(range.offset, range.offset + range.length);
  if (bytes.byteLength !== range.length) {
    throw new BadDataError(
      `expected ${String(range.length)} bytes of the range, got ${String(bytes.byteLength)}`,
    );
  }
  return bytes;
}

export async function fetchText(
  url: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<string> {
  const res = await fetchChecked(url, signal, timeoutMs);
  return res.text();
}
