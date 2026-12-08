// Bounded, windowed task pool with ordered release.
//
// - At most `concurrency` tasks run at once.
// - Task i is not started while i >= released + window, so one slow task can
//   hold back at most `window` finished results (bounded memory).
// - `onReady` is called strictly in index order, never overlapping, and the
//   pool waits for it (backpressure).
// - The first final failure aborts everything in flight; the pool waits for
//   in-flight work to settle and reports every failure collected so far.

import { errorMessage } from "../guards";
import { ReorderBuffer } from "../pipeline/reorder";

export interface PoolOptions<T> {
  count: number;
  concurrency: number;
  window: number;
  signal: AbortSignal;
  /** Throws on final failure (after its own retries). */
  task: (index: number, signal: AbortSignal) => Promise<T>;
  onReady: (index: number, value: T) => Promise<void>;
}

export interface PoolFailure {
  index: number;
  error: string;
}

export type PoolResult =
  { ok: true } | { ok: false; cancelled: boolean; failures: PoolFailure[] };

export async function runPool<T>(opts: PoolOptions<T>): Promise<PoolResult> {
  const { count, signal: outer } = opts;
  const concurrency = Math.max(1, opts.concurrency);
  const window = Math.max(concurrency, opts.window);
  const ctrl = new AbortController();
  const signal = ctrl.signal;
  const onOuterAbort = (): void => {
    ctrl.abort(outer.reason);
  };
  if (outer.aborted) {
    onOuterAbort();
  } else {
    outer.addEventListener("abort", onOuterAbort, { once: true });
  }

  const failures: PoolFailure[] = [];
  const fail = (index: number, e: unknown): void => {
    if (signal.aborted) {
      return; // a consequence of an earlier failure or of cancellation
    }
    failures.push({ index, error: errorMessage(e) });
    ctrl.abort(new Error("a segment failed"));
  };

  const reorder = new ReorderBuffer<T>(opts.onReady);
  const inFlight = new Set<Promise<void>>();
  let next = 0;

  const start = (index: number): void => {
    const p: Promise<void> = opts
      .task(index, signal)
      .then(
        (value) => reorder.put(index, value),
        (e: unknown) => {
          fail(index, e);
        },
      )
      .catch((e: unknown) => {
        fail(index, e); // onReady (via put) failed
      })
      .finally(() => {
        inFlight.delete(p);
      });
    inFlight.add(p);
  };

  try {
    while (reorder.released < count && !signal.aborted) {
      while (
        inFlight.size < concurrency &&
        next < count &&
        next < reorder.released + window
      ) {
        start(next++);
      }
      if (inFlight.size === 0) {
        // Cannot happen with a correct ReorderBuffer; avoids spinning.
        fail(next, new Error("pool stalled"));
        break;
      }
      await Promise.race(inFlight);
    }
    await Promise.all(inFlight);
  } finally {
    outer.removeEventListener("abort", onOuterAbort);
  }

  if (failures.length > 0) {
    return { ok: false, cancelled: false, failures };
  }
  if (outer.aborted) {
    return { ok: false, cancelled: true, failures: [] };
  }
  return { ok: true };
}
