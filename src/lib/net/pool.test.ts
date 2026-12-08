import { describe, expect, it } from "vitest";
import { runPool } from "./pool";

/** Deterministic pseudo-random delays so failures are reproducible. */
function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new Error("aborted"));
      },
      { once: true },
    );
  });
}

describe("runPool", () => {
  it("respects concurrency and window, and releases in order", async () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const rand = rng(seed);
      const released: number[] = [];
      let running = 0;
      let maxRunning = 0;
      let maxAhead = 0;
      const result = await runPool({
        count: 40,
        concurrency: 4,
        window: 8,
        signal: new AbortController().signal,
        task: async (i, signal) => {
          maxAhead = Math.max(maxAhead, i - released.length);
          running++;
          maxRunning = Math.max(maxRunning, running);
          await delay(Math.floor(rand() * 8), signal);
          running--;
          return i * 10;
        },
        onReady: async (i, v) => {
          expect(v).toBe(i * 10);
          released.push(i);
          await delay(Math.floor(rand() * 2), new AbortController().signal);
        },
      });
      expect(result).toEqual({ ok: true });
      expect(released).toEqual([...Array(40).keys()]);
      expect(maxRunning).toBeLessThanOrEqual(4);
      expect(maxRunning).toBeGreaterThan(1);
      // task i only starts while i < released + window
      expect(maxAhead).toBeLessThan(8);
    }
  });

  it("aborts in-flight work on the first failure and reports it", async () => {
    const aborted: number[] = [];
    const released: number[] = [];
    const result = await runPool({
      count: 20,
      concurrency: 4,
      window: 8,
      signal: new AbortController().signal,
      task: async (i, signal) => {
        if (i === 5) {
          await delay(5, signal);
          throw new Error("HTTP 404");
        }
        try {
          await delay(i < 5 ? 1 : 50, signal);
        } catch (e) {
          aborted.push(i);
          throw e;
        }
        return i;
      },
      onReady: (i) => {
        released.push(i);
        return Promise.resolve();
      },
    });
    expect(result).toEqual({
      ok: false,
      cancelled: false,
      failures: [{ index: 5, error: "HTTP 404" }],
    });
    expect(released).toEqual([0, 1, 2, 3, 4]);
    expect(aborted.length).toBeGreaterThan(0);
  });

  it("reports cancellation from the outer signal", async () => {
    const ctrl = new AbortController();
    const started: number[] = [];
    const promise = runPool({
      count: 10,
      concurrency: 2,
      window: 4,
      signal: ctrl.signal,
      task: async (i, signal) => {
        started.push(i);
        await delay(1000, signal);
        return i;
      },
      onReady: () => Promise.resolve(),
    });
    setTimeout(() => {
      ctrl.abort();
    }, 5);
    expect(await promise).toEqual({ ok: false, cancelled: true, failures: [] });
    expect(started).toEqual([0, 1]);
  });

  it("treats a failing onReady as a failure", async () => {
    const result = await runPool({
      count: 3,
      concurrency: 2,
      window: 4,
      signal: new AbortController().signal,
      task: (i) => Promise.resolve(i),
      onReady: (i) =>
        i === 1 ? Promise.reject(new Error("worker died")) : Promise.resolve(),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failures[0]?.error).toBe("worker died");
    }
  });

  it("handles an empty job", async () => {
    const result = await runPool({
      count: 0,
      concurrency: 2,
      window: 4,
      signal: new AbortController().signal,
      task: () => Promise.reject(new Error("never")),
      onReady: () => Promise.resolve(),
    });
    expect(result).toEqual({ ok: true });
  });
});
