import { describe, expect, it } from "vitest";
import { defaultFilename, sanitizeFilename } from "./filename";

describe("defaultFilename", () => {
  it("uses the playlist's parent folder, like urls.fsx", () => {
    expect(
      defaultFilename("https://cdn.x/videos/content-1/index.m3u8?t=1", "Tab"),
    ).toBe("content-1.mp4");
    expect(defaultFilename("https://cdn.x/My%20Talk/index.m3u8", null)).toBe(
      "My Talk.mp4",
    );
  });

  it("falls back to the tab title for generic or missing folders", () => {
    for (const url of [
      "https://cdn.x/hls/index.m3u8",
      "https://cdn.x/a/720p/index.m3u8",
      "https://cdn.x/12345/index.m3u8",
      "https://cdn.x/0f3a9c2b7d1e4f60a8b9/index.m3u8",
      "https://cdn.x/index.m3u8",
    ]) {
      expect(defaultFilename(url, "Lesson 3: Intro")).toBe(
        "Lesson 3 Intro.mp4",
      );
    }
  });

  it("ends up with video.mp4 when nothing is usable", () => {
    expect(defaultFilename("https://cdn.x/hls/index.m3u8", null)).toBe(
      "video.mp4",
    );
    expect(defaultFilename("not a url", "")).toBe("video.mp4");
  });
});

describe("sanitizeFilename", () => {
  it("strips reserved and control characters and collapses whitespace", () => {
    expect(sanitizeFilename('a/b\\c:d*e?f"g<h>i|j')).toBe(
      "a b c d e f g h i j.mp4",
    );
    expect(sanitizeFilename(`x${String.fromCharCode(1)}\n\t y`)).toBe(
      "x y.mp4",
    );
  });

  it("forces a single .mp4 extension and trims dots", () => {
    expect(sanitizeFilename("clip.MP4")).toBe("clip.mp4");
    expect(sanitizeFilename("..hidden..")).toBe("hidden.mp4");
    expect(sanitizeFilename("   ")).toBe("video.mp4");
  });

  it("caps the length at 120 characters before the extension", () => {
    const out = sanitizeFilename("x".repeat(500));
    expect(out).toBe(`${"x".repeat(120)}.mp4`);
  });
});
