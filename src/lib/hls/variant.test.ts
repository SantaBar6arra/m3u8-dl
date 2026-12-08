import { describe, expect, it } from "vitest";
import { isEncrypted, totalDuration, unsupportedFeatures } from "./check";
import type {
  AudioRendition,
  MasterPlaylist,
  MediaPlaylist,
  Segment,
  Variant,
} from "./types";
import { audioFor, pickDefaultAudio, pickDefaultVariant } from "./variant";

function variant(p: Partial<Variant>): Variant {
  return {
    url: "https://x/v.m3u8",
    bandwidth: 1,
    resolution: null,
    codecs: [],
    audioGroup: null,
    ...p,
  };
}

function rendition(p: Partial<AudioRendition>): AudioRendition {
  return {
    groupId: "aud",
    name: "English",
    language: "en",
    isDefault: false,
    url: "https://x/a.m3u8",
    ...p,
  };
}

function masterOf(
  variants: Variant[],
  audio: AudioRendition[] = [],
): MasterPlaylist {
  return { kind: "master", url: "https://x/m.m3u8", variants, audio };
}

describe("variants", () => {
  it("picks the highest bandwidth, ties to larger resolution", () => {
    const m = masterOf([
      variant({ bandwidth: 500 }),
      variant({ bandwidth: 900, resolution: { width: 640, height: 360 } }),
      variant({ bandwidth: 900, resolution: { width: 1280, height: 720 } }),
    ]);
    expect(pickDefaultVariant(m)).toBe(2);
  });

  it("accepts every codec now that ffmpeg converts", () => {
    const m = masterOf([
      variant({ bandwidth: 500 }),
      variant({ bandwidth: 5000, codecs: ["hvc1.1.6.L93.B0", "ec-3"] }),
    ]);
    expect(pickDefaultVariant(m)).toBe(1);
  });

  it("returns null for a master with no variants", () => {
    expect(pickDefaultVariant(masterOf([]))).toBeNull();
  });
});

describe("audio renditions", () => {
  const m = masterOf(
    [],
    [
      rendition({ name: "English" }),
      rendition({ name: "Deutsch", language: "de", isDefault: true }),
      rendition({ groupId: "other", name: "Other" }),
    ],
  );

  it("lists only the variant's group; none when its audio is muxed", () => {
    expect(
      audioFor(variant({ audioGroup: "aud" }), m).map((a) => a.name),
    ).toEqual(["English", "Deutsch"]);
    expect(audioFor(variant({}), m)).toEqual([]);
    expect(audioFor(variant({ audioGroup: "muxed" }), m)).toEqual([]);
  });

  it("defaults to DEFAULT=YES, else the first", () => {
    expect(pickDefaultAudio(audioFor(variant({ audioGroup: "aud" }), m))).toBe(
      1,
    );
    expect(pickDefaultAudio([rendition({}), rendition({})])).toBe(0);
    expect(pickDefaultAudio([])).toBeNull();
  });
});

function seg(p: Partial<Segment>): Segment {
  return {
    index: 0,
    sequence: 0,
    url: "https://x/s.ts",
    durationSec: 4,
    key: { method: "NONE" },
    discontinuityBefore: false,
    range: null,
    map: null,
    ...p,
  };
}

function mediaOf(p: Partial<MediaPlaylist>): MediaPlaylist {
  return {
    kind: "media",
    url: "https://x/i.m3u8",
    segments: [seg({})],
    endList: true,
    maps: [],
    ...p,
  };
}

describe("unsupportedFeatures", () => {
  it("accepts VOD playlists with fMP4, byte ranges and discontinuities", () => {
    expect(unsupportedFeatures(mediaOf({}))).toEqual([]);
    expect(
      unsupportedFeatures(
        mediaOf({
          maps: [
            { url: "https://x/init.mp4", range: null, key: { method: "NONE" } },
          ],
          segments: [
            seg({ map: 0, range: { offset: 0, length: 10 } }),
            seg({ map: 0, discontinuityBefore: true }),
          ],
        }),
      ),
    ).toEqual([]);
  });

  it("reports each unsupported feature", () => {
    const cases: [Partial<MediaPlaylist>, RegExp][] = [
      [{ segments: [] }, /no segments/],
      [{ endList: false }, /live/],
      [
        {
          segments: [
            seg({ key: { method: "UNSUPPORTED", raw: "SAMPLE-AES" } }),
          ],
        },
        /encryption/,
      ],
      [
        {
          maps: [
            {
              url: "https://x/init.mp4",
              range: null,
              key: { method: "AES-128", uri: "https://x/k", iv: null },
            },
          ],
        },
        /no IV/,
      ],
    ];
    for (const [p, re] of cases) {
      const problems = unsupportedFeatures(mediaOf(p));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(re);
    }
  });

  it("computes duration and encryption", () => {
    const m = mediaOf({
      segments: [
        seg({ durationSec: 4 }),
        seg({
          durationSec: 2.5,
          key: { method: "AES-128", uri: "https://x/k", iv: null },
        }),
      ],
    });
    expect(totalDuration(m)).toBe(6.5);
    expect(isEncrypted(m)).toBe(true);
    expect(isEncrypted(mediaOf({}))).toBe(false);
  });
});
