// Static server over test/fixtures with fault injection by path prefix:
//   /plain/...            served as is
//   /flaky/<dir>/...      every segment fails once with 503, then works
//   /broken/<dir>/...     segment_5.ts is 404
//   /slow/<dir>/...       each segment is delayed by 300 ms
//   /live/<dir>/...       playlists lose their #EXT-X-ENDLIST
//   /norange/<dir>/...    Range headers are ignored (whole file, 200)
// Otherwise a `Range: bytes=a-b` request gets a 206 with just those bytes.

import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { FIXTURES } from "./media";

export interface FixtureServer {
  base: string;
  requests: string[];
  close: () => Promise<void>;
}

const TYPES: Record<string, string> = {
  ".m3u8": "application/vnd.apple.mpegurl",
  ".ts": "video/mp2t",
  ".m4s": "video/iso.segment",
  ".mp4": "video/mp4",
  ".html": "text/html; charset=utf-8",
  ".bin": "application/octet-stream",
};

export async function startFixtureServer(port = 0): Promise<FixtureServer> {
  const requests: string[] = [];
  const failedOnce = new Set<string>();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    requests.push(url.pathname);
    void (async () => {
      let rel = decodeURIComponent(url.pathname);
      let mode = "";
      const m = /^\/(flaky|broken|slow|live|norange)(\/.*)$/.exec(rel);
      if (m?.[1] !== undefined && m[2] !== undefined) {
        mode = m[1];
        rel = m[2];
      }
      const file = path.join(FIXTURES, path.normalize(rel));
      if (!file.startsWith(FIXTURES)) {
        res.statusCode = 403;
        res.end();
        return;
      }
      const isSegment = /\.(ts|m4s|mp4|aac)$/.test(file);
      if (mode === "flaky" && isSegment && !failedOnce.has(rel)) {
        failedOnce.add(rel);
        res.statusCode = 503;
        res.end();
        return;
      }
      if (mode === "broken" && path.basename(file) === "segment_5.ts") {
        res.statusCode = 404;
        res.end();
        return;
      }
      if (mode === "slow" && isSegment) {
        await new Promise((r) => setTimeout(r, 300));
      }
      let body: Buffer;
      try {
        body = await readFile(file);
      } catch {
        res.statusCode = 404;
        res.end();
        return;
      }
      if (mode === "live" && file.endsWith(".m3u8")) {
        body = Buffer.from(body.toString("utf8").replace("#EXT-X-ENDLIST", ""));
      }
      res.setHeader(
        "Content-Type",
        TYPES[path.extname(file)] ?? "application/octet-stream",
      );
      const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
      if (mode !== "norange" && range?.[1] !== undefined && range[2]) {
        const start = Number(range[1]);
        const end = Math.min(Number(range[2]), body.length - 1);
        res.statusCode = 206;
        res.setHeader(
          "Content-Range",
          `bytes ${String(start)}-${String(end)}/${String(body.length)}`,
        );
        res.end(body.subarray(start, end + 1));
        return;
      }
      res.end(body);
    })();
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  const addr = server.address();
  if (addr === null || typeof addr === "string") {
    throw new Error("server has no address");
  }
  return {
    base: `http://127.0.0.1:${String(addr.port)}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}
