import { describe, expect, it } from "vitest";
import { isPlaylistResponse, isSubtitleResponse } from "./detect";
import { describePlaylist } from "./hls/inspect";

describe("isPlaylistResponse", () => {
  it("matches .m3u8 paths, ignoring query strings and case", () => {
    expect(
      isPlaylistResponse({
        url: "https://a/b/index.M3U8?t=1",
        statusCode: 200,
      }),
    ).toBe(true);
    expect(
      isPlaylistResponse({ url: "https://a/b/x.m3u8.js", statusCode: 200 }),
    ).toBe(false);
  });

  it("matches HLS content types", () => {
    for (const value of [
      "application/vnd.apple.mpegurl",
      "Application/X-MPEGURL; charset=utf-8",
    ]) {
      expect(
        isPlaylistResponse({
          url: "https://a/api/stream?id=1",
          statusCode: 200,
          responseHeaders: [{ name: "Content-Type", value }],
        }),
      ).toBe(true);
    }
    expect(
      isPlaylistResponse({
        url: "https://a/api/stream?id=1",
        statusCode: 200,
        responseHeaders: [{ name: "content-type", value: "video/mp2t" }],
      }),
    ).toBe(false);
  });

  it("ignores non-200 responses", () => {
    expect(
      isPlaylistResponse({ url: "https://a/index.m3u8", statusCode: 404 }),
    ).toBe(false);
    expect(
      isPlaylistResponse({ url: "https://a/index.m3u8", statusCode: 304 }),
    ).toBe(false);
  });
});

describe("isSubtitleResponse", () => {
  it("matches .vtt paths and the WebVTT content type", () => {
    expect(
      isSubtitleResponse({ url: "https://a/subs/en.VTT?x=1", statusCode: 200 }),
    ).toBe(true);
    expect(
      isSubtitleResponse({
        url: "https://a/api/subs?id=1",
        statusCode: 200,
        responseHeaders: [
          { name: "Content-Type", value: "text/vtt; charset=utf-8" },
        ],
      }),
    ).toBe(true);
    expect(
      isSubtitleResponse({ url: "https://a/index.m3u8", statusCode: 200 }),
    ).toBe(false);
    expect(
      isSubtitleResponse({ url: "https://a/en.vtt", statusCode: 404 }),
    ).toBe(false);
  });
});

describe("describePlaylist", () => {
  it("summarises a media playlist", () => {
    const r = describePlaylist(
      '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:4,\na.ts\n#EXTINF:2.5,\nb.ts\n',
      "https://x/v/index.m3u8",
    );
    expect(r).toEqual({
      kind: "media",
      url: "https://x/v/index.m3u8",
      segments: 2,
      durationSec: 6.5,
      encrypted: true,
      problems: ["live streams are not supported (no #EXT-X-ENDLIST)"],
    });
  });

  it("lists variants, the default, and separate audio per variant", () => {
    const r = describePlaylist(
      `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",URI="en.m3u8"
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Deutsch",LANGUAGE="de",DEFAULT=YES,URI="de.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=9000000,CODECS="hvc1.1.6.L93.B0,mp4a.40.2",AUDIO="aud"
hevc.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2"
sd.m3u8
`,
      "https://x/m.m3u8",
    );
    expect(r).toEqual({
      kind: "master",
      url: "https://x/m.m3u8",
      defaultIndex: 0,
      variants: [
        {
          url: "https://x/hevc.m3u8",
          bandwidth: 9000000,
          resolution: null,
          codecs: "hvc1.1.6.L93.B0, mp4a.40.2",
          audio: [
            { name: "English", language: "en", url: "https://x/en.m3u8" },
            { name: "Deutsch", language: "de", url: "https://x/de.m3u8" },
          ],
          defaultAudio: 1,
        },
        {
          url: "https://x/sd.m3u8",
          bandwidth: 800000,
          resolution: "640x360",
          codecs: "avc1.64001e, mp4a.40.2",
          audio: [],
          defaultAudio: null,
        },
      ],
    });
  });

  it("reports parse errors", () => {
    expect(describePlaylist("<html>", "https://x/a.m3u8")).toMatchObject({
      kind: "error",
    });
  });
});
