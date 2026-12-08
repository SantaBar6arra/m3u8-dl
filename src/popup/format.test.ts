import { describe, expect, it } from "vitest";
import { audioLabel, duration, mb, shortUrl, variantLabel } from "./format";

describe("mb", () => {
  it("shows megabytes with one decimal", () => {
    expect(mb(0)).toBe("0.0 MB");
    expect(mb(1.5 * 1024 * 1024)).toBe("1.5 MB");
  });
});

describe("duration", () => {
  it("uses m:ss below an hour", () => {
    expect(duration(0)).toBe("0:00");
    expect(duration(30.4)).toBe("0:30");
    expect(duration(59.6)).toBe("1:00");
    expect(duration(3599)).toBe("59:59");
  });

  it("uses h:mm:ss from an hour", () => {
    expect(duration(3600)).toBe("1:00:00");
    expect(duration(3725)).toBe("1:02:05");
  });
});

describe("shortUrl", () => {
  it("keeps host and path, drops scheme and query", () => {
    expect(shortUrl("https://cdn.example.com:8443/a/index.m3u8?t=1")).toBe(
      "cdn.example.com:8443/a/index.m3u8",
    );
  });

  it("returns non-URLs unchanged", () => {
    expect(shortUrl("not a url")).toBe("not a url");
  });
});

describe("variantLabel", () => {
  it("joins resolution, bitrate and codecs", () => {
    expect(
      variantLabel({
        resolution: "1280x720",
        bandwidth: 2_500_000,
        codecs: "avc1.64001f,mp4a.40.2",
      }),
    ).toBe("1280x720, 2500 kb/s, avc1.64001f,mp4a.40.2");
  });

  it("marks an unknown resolution and skips empty codecs", () => {
    expect(
      variantLabel({ resolution: null, bandwidth: 800_400, codecs: "" }),
    ).toBe("?, 800 kb/s");
  });
});

describe("audioLabel", () => {
  it("adds the language when the name lacks it", () => {
    expect(audioLabel({ name: "Deutsch", language: "de" })).toBe(
      "Deutsch (de)",
    );
  });

  it("leaves the name alone when it has the language or none is given", () => {
    expect(audioLabel({ name: "English (en)", language: "en" })).toBe(
      "English (en)",
    );
    expect(audioLabel({ name: "Commentary", language: null })).toBe(
      "Commentary",
    );
  });
});
