import { describe, expect, it } from "vitest";
import { parseAttributeList, parseIv, parsePlaylist } from "./parse";
import type { MasterPlaylist, MediaPlaylist } from "./types";

const BASE = "https://cdn.example.com/videos/content-1/index.m3u8?token=abc";

function media(text: string, url = BASE): MediaPlaylist {
  const r = parsePlaylist(text, url);
  if (!r.ok || r.playlist.kind !== "media") {
    throw new Error(`expected a media playlist: ${JSON.stringify(r)}`);
  }
  return r.playlist;
}

function master(text: string, url = BASE): MasterPlaylist {
  const r = parsePlaylist(text, url);
  if (!r.ok || r.playlist.kind !== "master") {
    throw new Error(`expected a master playlist: ${JSON.stringify(r)}`);
  }
  return r.playlist;
}

const VOD = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:4
#EXT-X-MEDIA-SEQUENCE:7
#EXTINF:4.0,
segment_1.ts
#EXTINF:3.5,
/abs/segment_2.ts?sig=1
#EXTINF:2,
https://other.example.net/x/segment_3.ts
#EXT-X-ENDLIST
`;

describe("parsePlaylist", () => {
  it("parses a media playlist and resolves relative, root-relative and absolute URIs", () => {
    const p = media(VOD);
    expect(p.endList).toBe(true);
    expect(p.segments.map((s) => s.url)).toEqual([
      "https://cdn.example.com/videos/content-1/segment_1.ts",
      "https://cdn.example.com/abs/segment_2.ts?sig=1",
      "https://other.example.net/x/segment_3.ts",
    ]);
    expect(p.segments.map((s) => s.durationSec)).toEqual([4, 3.5, 2]);
    expect(p.segments.map((s) => s.index)).toEqual([0, 1, 2]);
    expect(p.segments.map((s) => s.sequence)).toEqual([7, 8, 9]);
    expect(p.segments.every((s) => s.key.method === "NONE")).toBe(true);
  });

  it("handles CRLF line endings and a BOM", () => {
    const bom = String.fromCharCode(0xfeff);
    const p = media(bom + VOD.replace(/\n/g, "\r\n"));
    expect(p.segments).toHaveLength(3);
    expect(p.endList).toBe(true);
  });

  it("rejects text without #EXTM3U and relative playlist URLs", () => {
    expect(parsePlaylist("hello\n", BASE).ok).toBe(false);
    expect(parsePlaylist(VOD, "index.m3u8").ok).toBe(false);
  });

  it("reports a missing ENDLIST as not ended", () => {
    expect(media(VOD.replace("#EXT-X-ENDLIST", "")).endList).toBe(false);
  });

  it("carries keys forward and resets them on METHOD=NONE", () => {
    const p = media(`#EXTM3U
#EXT-X-MEDIA-SEQUENCE:1
#EXT-X-KEY:METHOD=AES-128,URI="keys/k1.bin?x=1,2",IV=0x0A
#EXTINF:4,
a.ts
#EXTINF:4,
b.ts
#EXT-X-KEY:METHOD=NONE
#EXTINF:4,
c.ts
#EXT-X-KEY:METHOD=AES-128,URI="https://keys.example.org/k2"
#EXTINF:4,
d.ts
#EXT-X-ENDLIST`);
    const [a, b, c, d] = p.segments;
    expect(a?.key).toEqual(b?.key);
    if (a?.key.method !== "AES-128") {
      throw new Error("expected AES-128");
    }
    expect(a.key.uri).toBe(
      "https://cdn.example.com/videos/content-1/keys/k1.bin?x=1,2",
    );
    const iv = new Uint8Array(16);
    iv[15] = 0x0a;
    expect(a.key.iv).toEqual(iv);
    expect(c?.key).toEqual({ method: "NONE" });
    expect(d?.key).toEqual({
      method: "AES-128",
      uri: "https://keys.example.org/k2",
      iv: null,
    });
  });

  it("marks SAMPLE-AES, non-identity key formats and bad IVs as unsupported", () => {
    for (const tag of [
      'METHOD=SAMPLE-AES,URI="k"',
      'METHOD=AES-128,URI="k",KEYFORMAT="com.apple.streamingkeydelivery"',
      'METHOD=AES-128,URI="k",IV=0xZZ',
      "METHOD=AES-128",
    ]) {
      const p = media(`#EXTM3U\n#EXT-X-KEY:${tag}\n#EXTINF:1,\na.ts\n`);
      expect(p.segments[0]?.key.method).toBe("UNSUPPORTED");
    }
  });

  it("reads discontinuities, init sections and byte ranges", () => {
    const p = media(`#EXTM3U
#EXT-X-KEY:METHOD=AES-128,URI="k",IV=0x1
#EXT-X-MAP:URI="init.mp4",BYTERANGE="700@0"
#EXT-X-KEY:METHOD=NONE
#EXTINF:4,
a.m4s
#EXT-X-DISCONTINUITY
#EXT-X-MAP:URI="init2.mp4"
#EXT-X-BYTERANGE:1000@50
#EXTINF:4,
all.m4s
#EXT-X-BYTERANGE:500
#EXTINF:4,
all.m4s
#EXT-X-ENDLIST`);
    expect(p.segments.map((s) => s.discontinuityBefore)).toEqual([
      false,
      true,
      false,
    ]);
    expect(p.maps.map((m) => [m.url.split("/").at(-1), m.range])).toEqual([
      ["init.mp4", { offset: 0, length: 700 }],
      ["init2.mp4", null],
    ]);
    expect(p.maps[0]?.key.method).toBe("AES-128");
    expect(p.maps[1]?.key.method).toBe("NONE");
    expect(p.segments.map((s) => s.map)).toEqual([0, 1, 1]);
    // A range without an offset continues where the last one on that URL ended.
    expect(p.segments.map((s) => s.range)).toEqual([
      null,
      { offset: 50, length: 1000 },
      { offset: 1050, length: 500 },
    ]);
  });

  it("prefixes relative segment and map URIs, but not keys or absolute ones", () => {
    const cdn = "https://media.example.org/store/";
    const r = parsePlaylist(
      `#EXTM3U
#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x1
#EXT-X-MAP:URI="init.mp4"
#EXTINF:4,
a.m4s
#EXTINF:4,
https://other.example.net/b.m4s
#EXT-X-ENDLIST`,
      BASE,
      cdn,
    );
    if (!r.ok || r.playlist.kind !== "media") {
      throw new Error(JSON.stringify(r));
    }
    const p = r.playlist;
    expect(p.maps.map((m) => m.url)).toEqual([`${cdn}init.mp4`]);
    expect(p.segments.map((s) => s.url)).toEqual([
      `${cdn}a.m4s`,
      "https://other.example.net/b.m4s",
    ]);
    const key = p.segments[0]?.key;
    expect(key?.method === "AES-128" ? key.uri : null).toBe(
      "https://cdn.example.com/videos/content-1/key.bin",
    );
  });

  it("rejects a byte range without an offset and nothing before it", () => {
    const r = parsePlaylist(
      "#EXTM3U\n#EXT-X-BYTERANGE:100\n#EXTINF:1,\na.ts\n",
      "https://x/i.m3u8",
    );
    expect(r).toMatchObject({ ok: false, error: /BYTERANGE/ });
  });

  it("parses a master playlist with variants and audio renditions", () => {
    const p = master(`#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="en",URI="audio/en.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="muxed",NAME="en"
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2",AUDIO="muxed"
hd/index.m3u8
#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1000,URI="iframes.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=300000,CODECS="avc1.42e01e",AUDIO="aud"
/sd/index.m3u8?t=1
`);
    expect(p.audio).toEqual([
      {
        groupId: "aud",
        name: "en",
        language: null,
        isDefault: false,
        url: "https://cdn.example.com/videos/content-1/audio/en.m3u8",
      },
    ]);
    expect(p.variants).toEqual([
      {
        url: "https://cdn.example.com/videos/content-1/hd/index.m3u8",
        bandwidth: 800000,
        resolution: { width: 1280, height: 720 },
        codecs: ["avc1.64001f", "mp4a.40.2"],
        audioGroup: "muxed",
      },
      {
        url: "https://cdn.example.com/sd/index.m3u8?t=1",
        bandwidth: 300000,
        resolution: null,
        codecs: ["avc1.42e01e"],
        audioGroup: "aud",
      },
    ]);
  });
});

describe("parseAttributeList", () => {
  it("handles quoted commas and unquoted values", () => {
    const a = parseAttributeList(
      'BANDWIDTH=1,CODECS="avc1.4d401f,mp4a.40.2",RESOLUTION=640x360',
    );
    expect(a.get("BANDWIDTH")).toBe("1");
    expect(a.get("CODECS")).toBe("avc1.4d401f,mp4a.40.2");
    expect(a.get("RESOLUTION")).toBe("640x360");
  });
});

describe("parseIv", () => {
  it("parses full and short hex, rejects garbage", () => {
    expect(parseIv("0x00112233445566778899aabbccddeeff")).toEqual(
      Uint8Array.from([
        0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa, 0xbb,
        0xcc, 0xdd, 0xee, 0xff,
      ]),
    );
    expect(parseIv("0X1")?.[15]).toBe(1);
    expect(parseIv("1234")).toBeNull();
    expect(parseIv(`0x${"f".repeat(33)}`)).toBeNull();
  });
});
