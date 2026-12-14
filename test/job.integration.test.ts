// M6 in Node: JobController with real HTTP (fixture server with fault
// injection) and the system ffmpeg instead of ffmpeg.wasm, run with the same
// arguments.

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fetchBytes, fetchText } from "../src/lib/net/retry";
import {
  JobController,
  type JobDeps,
  type JobOutcome,
  type JobProgress,
} from "../src/lib/pipeline/job";
import type { Remuxer } from "../src/lib/pipeline/remux";
import type { JobSpec } from "../src/messages/job";
import {
  decodeErrors,
  ensureFixtures,
  ffmpegRemux,
  FIXTURES,
  hasFfmpeg,
  probe,
  subtitleText,
  subtitleTitles,
  videoFrameHashes,
  audioFrameHashes,
} from "./helpers/media";
import { createNodeRemuxer } from "./helpers/node-remuxer";
import { startFixtureServer, type FixtureServer } from "./helpers/server";

function spec(url: string, p: Partial<JobSpec> = {}): JobSpec {
  return {
    jobId: "test",
    mediaPlaylistUrl: url,
    audioPlaylistUrl: null,
    uriPrefix: null,
    subtitleUrls: [],
    filename: "out.mp4",
    concurrency: 6,
    maxAttempts: 3,
    ...p,
  };
}

function controller(s: JobSpec, deps: Partial<JobDeps> = {}): JobController {
  return new JobController(s, {
    fetchBytes,
    fetchText,
    createRemuxer: createNodeRemuxer,
    backoffMs: [5, 5],
    timeoutMs: 5000,
    ...deps,
  });
}

/** The node remuxer, but storing a file fails like a full OPFS would. */
function quotaRemuxer(failOn: "addFile" | "remux"): () => Remuxer {
  return () => {
    const inner = createNodeRemuxer();
    const quota = new DOMException(
      "The operation failed because it would cause the application to exceed its storage quota.",
      "QuotaExceededError",
    );
    return {
      addFile: (name, bytes) =>
        failOn === "addFile"
          ? Promise.reject(quota)
          : inner.addFile(name, bytes),
      // The worker reports errors as text; the name is lost on the way.
      remux: (playlists, args) =>
        failOn === "remux"
          ? Promise.reject(new Error(quota.message))
          : inner.remux(playlists, args),
      dispose: () => {
        inner.dispose();
      },
    };
  };
}

async function bytesOf(o: JobOutcome): Promise<Uint8Array> {
  if (o.kind !== "output") {
    throw new Error(`expected output, got ${JSON.stringify(o)}`);
  }
  return new Uint8Array(await o.blob.arrayBuffer());
}

describe.skipIf(!hasFfmpeg())("JobController end to end (Node)", () => {
  let server: FixtureServer;
  const dir = mkdtempSync(path.join(tmpdir(), "m3u8dl-job-"));
  let plainBytes: Uint8Array;

  beforeAll(async () => {
    ensureFixtures();
    server = await startFixtureServer();
  }, 60_000);

  afterAll(async () => {
    await server.close();
  });

  it("turns the plain fixture into a valid MP4 and reports progress", async () => {
    const seen: JobProgress[] = [];
    const out = await controller(spec(`${server.base}/plain/index.m3u8`)).run(
      (p) => seen.push(p),
    );
    plainBytes = await bytesOf(out);
    const file = path.join(dir, "plain.mp4");
    writeFileSync(file, plainBytes);
    const info = probe(file);
    expect(info.streams.map((s) => s.codecName)).toEqual(["h264", "aac"]);
    expect(info.durationSec).toBeGreaterThan(29.9);
    expect(decodeErrors(file)).toBe("");
    expect(seen.at(0)).toEqual({ done: 0, total: 8, bytes: 0 });
    expect(seen.at(-1)?.done).toBe(8);
  });

  it("adds chosen WebVTT files as subtitle tracks, keeping their cue times", async () => {
    const out = await controller(
      spec(`${server.base}/plain/index.m3u8`, {
        subtitleUrls: [
          `${server.base}/subs/en.vtt`,
          `${server.base}/subs/de.vtt`,
        ],
      }),
    ).run(() => undefined);
    const file = path.join(dir, "plain-subs.mp4");
    writeFileSync(file, await bytesOf(out));
    expect(probe(file).streams.map((s) => s.codecName)).toEqual([
      "h264",
      "aac",
      "mov_text",
      "mov_text",
    ]);
    expect(subtitleTitles(file)).toEqual(["en", "de"]);
    const en = subtitleText(file, 0);
    expect(en).toContain("00:05.000 --> 00:07.000\nHello from the first cue");
    expect(en).toContain("00:12.500 --> 00:15.000\nAnd a second one");
    expect(subtitleText(file, 1)).toContain("Hallo vom ersten Untertitel");
    expect(decodeErrors(file)).toBe("");
  });

  it("fails without output when a subtitle file is not WebVTT", async () => {
    const out = await controller(
      spec(`${server.base}/plain/index.m3u8`, {
        subtitleUrls: [`${server.base}/plain/index.m3u8`],
      }),
    ).run(() => undefined);
    expect(out).toMatchObject({
      kind: "failed",
      failures: [{ label: "subtitles 1", error: /not WebVTT data/ }],
    });
  });

  it("fetches relative segments through the URL prefix when one is given", async () => {
    const before = server.requests.length;
    const out = await controller(
      spec(`${server.base}/plain/index.m3u8`, {
        uriPrefix: `${server.base}/norange/plain/`,
      }),
    ).run(() => undefined);
    expect(await bytesOf(out)).toEqual(plainBytes);
    const segs = server.requests
      .slice(before)
      .filter((r) => r.includes("segment_"));
    expect(segs.length).toBe(8);
    expect(segs.every((r) => r.startsWith("/norange/plain/"))).toBe(true);
  });

  // midgop is cut like the real streams (mid-GOP, B-frames); mux.js turned
  // it into stripes and out-of-sync audio. Must equal urls.fsx's output.
  it("matches urls.fsx on the mid-GOP fixture frame for frame", async () => {
    const out = await controller(spec(`${server.base}/midgop/index.m3u8`)).run(
      () => undefined,
    );
    const ours = path.join(dir, "midgop.mp4");
    const reference = path.join(dir, "midgop-ref.mp4");
    writeFileSync(ours, await bytesOf(out));
    ffmpegRemux(path.join(FIXTURES, "midgop/index.m3u8"), reference);
    expect(decodeErrors(ours)).toBe("");
    expect(probe(ours)).toEqual(probe(reference));
    expect(videoFrameHashes(ours)).toEqual(videoFrameHashes(reference));
  });

  /** Runs a job and checks it against ffmpeg on the original playlists. */
  async function matchesReference(
    name: string,
    url: string,
    reference: { playlist: string; audio?: string },
    audioUrl: string | null = null,
  ): Promise<void> {
    const out = await controller(spec(url, { audioPlaylistUrl: audioUrl })).run(
      () => undefined,
    );
    const ours = path.join(dir, `${name}.mp4`);
    const ref = path.join(dir, `${name}-ref.mp4`);
    writeFileSync(ours, await bytesOf(out));
    ffmpegRemux(
      path.join(FIXTURES, reference.playlist),
      ref,
      reference.audio === undefined
        ? null
        : path.join(FIXTURES, reference.audio),
    );
    expect(decodeErrors(ours)).toBe("");
    const info = probe(ours);
    expect(info.streams.map((s) => s.codecType)).toEqual(["video", "audio"]);
    expect(info.durationSec).toBeGreaterThan(29.5);
    expect(info).toEqual(probe(ref));
    expect(videoFrameHashes(ours)).toEqual(videoFrameHashes(ref));
    expect(audioFrameHashes(ours)).toEqual(audioFrameHashes(ref));
  }

  for (const fixture of ["fmp4", "tsrange", "fmp4range", "disc"]) {
    it(`matches ffmpeg on ${fixture}/`, async () => {
      await matchesReference(fixture, `${server.base}/${fixture}/index.m3u8`, {
        playlist: `${fixture}/index.m3u8`,
      });
    });
  }

  it("slices byte ranges itself when the server ignores Range", async () => {
    await matchesReference(
      "norange",
      `${server.base}/norange/fmp4range/index.m3u8`,
      { playlist: "fmp4range/index.m3u8" },
    );
  });

  it("muxes a separate audio rendition in as a second input", async () => {
    await matchesReference(
      "sepaudio",
      `${server.base}/sepaudio/video/index.m3u8`,
      {
        playlist: "sepaudio/video/index.m3u8",
        audio: "sepaudio/de/index.m3u8",
      },
      `${server.base}/sepaudio/de/index.m3u8`,
    );
  });

  it("uses the chosen audio rendition, not just any", async () => {
    const out = await controller(
      spec(`${server.base}/sepaudio/video/index.m3u8`, {
        audioPlaylistUrl: `${server.base}/sepaudio/en/index.m3u8`,
      }),
    ).run(() => undefined);
    const ours = path.join(dir, "sepaudio-en.mp4");
    const de = path.join(dir, "sepaudio-de-ref.mp4");
    writeFileSync(ours, await bytesOf(out));
    ffmpegRemux(
      path.join(FIXTURES, "sepaudio/video/index.m3u8"),
      de,
      path.join(FIXTURES, "sepaudio/de/index.m3u8"),
    );
    expect(audioFrameHashes(ours)).not.toEqual(audioFrameHashes(de));
  });

  it("fails clearly when the video has no audio and none was chosen", async () => {
    const out = await controller(
      spec(`${server.base}/sepaudio/video/index.m3u8`),
    ).run(() => undefined);
    expect(out).toMatchObject({ kind: "failed", reason: /ffmpeg exited/ });
  });

  for (const enc of ["aes", "aes-noiv"]) {
    it(`decrypts ${enc}/ to the same MP4 as plain/`, async () => {
      const out = await controller(
        spec(`${server.base}/${enc}/index.m3u8`),
      ).run(() => undefined);
      expect(
        Buffer.from(await bytesOf(out)).equals(Buffer.from(plainBytes)),
      ).toBe(true);
    });
  }

  it("retries transient 503s per segment", async () => {
    const out = await controller(
      spec(`${server.base}/flaky/plain/index.m3u8`),
    ).run(() => undefined);
    expect(
      Buffer.from(await bytesOf(out)).equals(Buffer.from(plainBytes)),
    ).toBe(true);
  });

  it("produces nothing when a segment fails for good", async () => {
    const out = await controller(
      spec(`${server.base}/broken/plain/index.m3u8`),
    ).run(() => undefined);
    expect(out.kind).toBe("failed");
    if (out.kind === "failed") {
      expect(out.reason).toMatch(/downloads failed; no file was written/);
      expect(out.failures).toEqual([
        {
          index: 4,
          label: "video segment 5",
          url: `${server.base}/broken/plain/segment_5.ts`,
          error: "HTTP 404",
        },
      ]);
    }
  });

  it("can be cancelled mid-job", async () => {
    const c = controller(spec(`${server.base}/slow/plain/index.m3u8`));
    const running = c.run(() => undefined);
    setTimeout(() => {
      c.cancel();
    }, 100);
    expect(await running).toEqual({ kind: "cancelled" });
  });

  it("refuses master and live playlists", async () => {
    const master = await controller(
      spec(`${server.base}/master/index.m3u8`),
    ).run(() => undefined);
    expect(master).toMatchObject({ kind: "failed", reason: /master/ });
    const live = await controller(
      spec(`${server.base}/live/plain/index.m3u8`),
    ).run(() => undefined);
    expect(live).toMatchObject({ kind: "failed", reason: /live/ });
  });

  it("refuses before downloading when byte ranges show it cannot fit", async () => {
    const out = await controller(spec(`${server.base}/tsrange/index.m3u8`), {
      availableBytes: () => Promise.resolve(1_000_000),
    }).run(() => undefined);
    expect(out).toMatchObject({
      kind: "failed",
      reason:
        /^Not enough disk space.*needs about \d+(\.\d)? MB more; 1 MB is available/,
      failures: [],
    });
  });

  it("stops after a few segments once the estimate does not fit", async () => {
    const seen: JobProgress[] = [];
    const out = await controller(spec(`${server.base}/plain/index.m3u8`), {
      availableBytes: () => Promise.resolve(2_000_000),
    }).run((p) => seen.push(p));
    expect(out).toMatchObject({
      kind: "failed",
      reason: /^Not enough disk space.*2 MB is available/,
      failures: [],
    });
    expect(seen.at(-1)?.done).toBeLessThan(8);
  });

  it("goes ahead when there is room", async () => {
    const out = await controller(spec(`${server.base}/plain/index.m3u8`), {
      availableBytes: () => Promise.resolve(10_000_000_000),
    }).run(() => undefined);
    expect(out.kind).toBe("output");
  });

  for (const failOn of ["addFile", "remux"] as const) {
    it(`turns a quota error in ${failOn} into the disk-space message`, async () => {
      const out = await controller(spec(`${server.base}/plain/index.m3u8`), {
        createRemuxer: quotaRemuxer(failOn),
      }).run(() => undefined);
      expect(out).toMatchObject({
        kind: "failed",
        reason: /^Not enough disk space.*Free up disk space and try again/,
        failures: [],
      });
    });
  }

  it("reports an unreachable playlist", async () => {
    const out = await controller(
      spec(`${server.base}/nope/index.m3u8`, { maxAttempts: 1 }),
    ).run(() => undefined);
    expect(out).toMatchObject({
      kind: "failed",
      reason: "could not load the playlist: HTTP 404",
    });
  });
});
