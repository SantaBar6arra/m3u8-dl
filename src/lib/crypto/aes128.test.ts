import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ensureFixtures,
  FIXTURES,
  hasFfmpeg,
} from "../../../test/helpers/media";
import { parsePlaylist } from "../hls/parse";
import type { Aes128Key, MediaPlaylist } from "../hls/types";
import { FatalError } from "../net/retry";
import { looksLikeMpegTs } from "../pipeline/sniff";
import { decryptSegment, ivFor, KeyCache } from "./aes128";

function bytes(file: string): Uint8Array<ArrayBuffer> {
  const b = readFileSync(file);
  const out = new Uint8Array(b.byteLength);
  out.set(b);
  return out;
}

const signal = new AbortController().signal;
const key = (iv: Uint8Array<ArrayBuffer> | null): Aes128Key => ({
  method: "AES-128",
  uri: "https://x/k",
  iv,
});

describe("ivFor", () => {
  it("uses the media sequence number as a 128-bit big-endian IV", () => {
    const iv = ivFor({ sequence: 0x01020304 }, key(null));
    expect([...iv]).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4]);
  });

  it("prefers the IV attribute", () => {
    const explicit = new Uint8Array(16).fill(7);
    expect(ivFor({ sequence: 5 }, key(explicit))).toBe(explicit);
  });
});

describe("KeyCache", () => {
  it("fetches each key once and rejects keys that are not 16 bytes", async () => {
    let calls = 0;
    const cache = new KeyCache((url) => {
      calls++;
      return Promise.resolve(
        url.endsWith("short") ? new Uint8Array(8) : new Uint8Array(16),
      );
    });
    await Promise.all([cache.get("k", signal), cache.get("k", signal)]);
    expect(calls).toBe(1);
    await expect(cache.get("short", signal)).rejects.toBeInstanceOf(FatalError);
  });

  it("evicts a failed fetch so a retry refetches", async () => {
    let calls = 0;
    const cache = new KeyCache(() => {
      calls++;
      return calls === 1
        ? Promise.reject(new Error("network"))
        : Promise.resolve(new Uint8Array(16));
    });
    await expect(cache.get("k", signal)).rejects.toThrow("network");
    await expect(cache.get("k", signal)).resolves.toBeDefined();
    expect(calls).toBe(2);
  });
});

describe.skipIf(!hasFfmpeg())("decryptSegment against fixtures", () => {
  let cache: KeyCache;

  function load(dir: string): MediaPlaylist {
    const file = path.join(FIXTURES, dir, "index.m3u8");
    const r = parsePlaylist(
      readFileSync(file, "utf8"),
      pathToFileURL(file).href,
    );
    if (!r.ok || r.playlist.kind !== "media") {
      throw new Error(`cannot parse ${file}`);
    }
    return r.playlist;
  }

  beforeAll(() => {
    ensureFixtures();
    cache = new KeyCache((url) =>
      Promise.resolve(bytes(new URL(url).pathname)),
    );
  }, 60_000);

  for (const dir of ["aes", "aes-noiv"]) {
    it(`decrypts ${dir}/ to the plain segments byte for byte`, async () => {
      const media = load(dir);
      expect(media.segments.length).toBeGreaterThan(1);
      for (const s of media.segments) {
        if (s.key.method !== "AES-128") {
          throw new Error("expected AES-128");
        }
        if (dir === "aes-noiv") {
          expect(s.key.iv).toBeNull();
        }
        const k = await cache.get(s.key.uri, signal);
        const plain = await decryptSegment(
          bytes(new URL(s.url).pathname),
          k,
          ivFor(s, s.key),
        );
        const expected = bytes(
          path.join(FIXTURES, "plain", path.basename(new URL(s.url).pathname)),
        );
        expect(looksLikeMpegTs(plain)).toBe(true);
        expect(Buffer.from(plain).equals(Buffer.from(expected))).toBe(true);
      }
    });
  }

  it("fails cleanly with the wrong key", async () => {
    const media = load("aes");
    const s = media.segments[0];
    if (s?.key.method !== "AES-128") {
      throw new Error("expected AES-128");
    }
    const wrong = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(16),
      { name: "AES-CBC" },
      false,
      ["decrypt"],
    );
    const data = bytes(new URL(s.url).pathname);
    // A wrong key either fails the padding check or yields garbage that the
    // MPEG-TS check rejects; both must be caught before transmuxing.
    const result = await decryptSegment(data, wrong, ivFor(s, s.key)).then(
      (plain) => looksLikeMpegTs(plain),
      () => false,
    );
    expect(result).toBe(false);
  });
});
