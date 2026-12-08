import http from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  BadDataError,
  FatalError,
  fetchBytes,
  HttpError,
  isRetryable,
  withRetry,
  type RetryPolicy,
} from "./retry";

const policy: RetryPolicy = {
  maxAttempts: 3,
  backoffMs: [500, 2000],
  timeoutMs: 1000,
};

describe("isRetryable", () => {
  it("retries transient failures only", () => {
    for (const s of [408, 429, 500, 502, 503]) {
      expect(isRetryable(new HttpError(s, "u"))).toBe(true);
    }
    for (const s of [400, 401, 403, 404, 410]) {
      expect(isRetryable(new HttpError(s, "u"))).toBe(false);
    }
    expect(isRetryable(new TypeError("Failed to fetch"))).toBe(true);
    expect(isRetryable(new BadDataError("not MPEG-TS"))).toBe(true);
    expect(isRetryable(new FatalError("key must be 16 bytes"))).toBe(false);
  });
});

describe("withRetry", () => {
  it("backs off 0.5 s then 2 s and succeeds on the third attempt", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const times: number[] = [];
      const p = withRetry(
        () => {
          times.push(Date.now());
          calls++;
          return calls < 3
            ? Promise.reject(new HttpError(503, "u"))
            : Promise.resolve("ok");
        },
        policy,
        new AbortController().signal,
      );
      await vi.advanceTimersByTimeAsync(3000);
      await expect(p).resolves.toBe("ok");
      expect(calls).toBe(3);
      const [t0 = 0, t1 = 0, t2 = 0] = times;
      expect([t1 - t0, t2 - t1]).toEqual([500, 2000]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives up after maxAttempts and says so", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const p = withRetry(
        () => {
          calls++;
          return Promise.reject(new HttpError(500, "u"));
        },
        policy,
        new AbortController().signal,
      );
      const check = expect(p).rejects.toThrow("HTTP 500 (after 3 attempts)");
      await vi.advanceTimersByTimeAsync(5000);
      await check;
      expect(calls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not retry a 404", async () => {
    let calls = 0;
    await expect(
      withRetry(
        () => {
          calls++;
          return Promise.reject(new HttpError(404, "u"));
        },
        policy,
        new AbortController().signal,
      ),
    ).rejects.toThrow(/^HTTP 404$/);
    expect(calls).toBe(1);
  });

  it("stops waiting when aborted during backoff", async () => {
    const ctrl = new AbortController();
    let calls = 0;
    const p = withRetry(
      () => {
        calls++;
        return Promise.reject(new HttpError(503, "u"));
      },
      policy,
      ctrl.signal,
    );
    setTimeout(() => {
      ctrl.abort();
    }, 10);
    await expect(p).rejects.toThrow();
    expect(calls).toBe(1);
  });
});

describe("fetchBytes", () => {
  let server: http.Server;
  let base = "";

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === "/ok") {
        res.end(Buffer.from([1, 2, 3]));
      } else if (req.url === "/slow") {
        setTimeout(() => res.end("late"), 2000);
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address();
    if (addr === null || typeof addr === "string") {
      throw new Error("no address");
    }
    base = `http://127.0.0.1:${String(addr.port)}`;
  });

  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it("returns the body bytes", async () => {
    const bytes = await fetchBytes(
      `${base}/ok`,
      new AbortController().signal,
      1000,
    );
    expect([...bytes]).toEqual([1, 2, 3]);
  });

  it("throws HttpError with the status", async () => {
    await expect(
      fetchBytes(`${base}/missing`, new AbortController().signal, 1000),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("times out", async () => {
    await expect(
      fetchBytes(`${base}/slow`, new AbortController().signal, 100),
    ).rejects.toThrow();
  });
});
