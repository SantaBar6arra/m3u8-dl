import { describe, expect, it } from "vitest";
import {
  isAbsoluteUri,
  normalizeUriPrefix,
  resolveMediaUri,
  uriPrefixProblem,
} from "./prefix";

const PLAYLIST = "https://api.example.com/v1/stream/42/index.m3u8?t=1";

describe("isAbsoluteUri", () => {
  it("knows schemes and protocol-relative URIs from relative paths", () => {
    expect(isAbsoluteUri("https://cdn.example.com/a.ts")).toBe(true);
    expect(isAbsoluteUri("HTTP://cdn.example.com/a.ts")).toBe(true);
    expect(isAbsoluteUri("data:video/mp2t;base64,AA")).toBe(true);
    expect(isAbsoluteUri("//cdn.example.com/a.ts")).toBe(true);
    expect(isAbsoluteUri("a.ts")).toBe(false);
    expect(isAbsoluteUri("/abs/a.ts")).toBe(false);
    expect(isAbsoluteUri("../up/a.ts?x=https://y")).toBe(false);
    expect(isAbsoluteUri("seg:1.ts")).toBe(true); // reads as a scheme
  });
});

describe("uriPrefixProblem / normalizeUriPrefix", () => {
  it("accepts http(s) URLs only", () => {
    expect(uriPrefixProblem("https://cdn.example.com/x/")).toBeNull();
    expect(uriPrefixProblem("http://127.0.0.1:8000/get?f=")).toBeNull();
    expect(uriPrefixProblem("cdn.example.com/x/")).toMatch(/absolute URL/);
    expect(uriPrefixProblem("ftp://cdn.example.com/")).toMatch(/http/);
  });

  it("trims and turns empty into null", () => {
    expect(normalizeUriPrefix("  https://a/b/ ")).toBe("https://a/b/");
    expect(normalizeUriPrefix("   ")).toBeNull();
    expect(normalizeUriPrefix(null)).toBeNull();
  });
});

describe("resolveMediaUri", () => {
  it("resolves against the playlist without a prefix", () => {
    expect(resolveMediaUri("a.ts", PLAYLIST, null)).toBe(
      "https://api.example.com/v1/stream/42/a.ts",
    );
  });

  it("prepends the prefix as text to relative URIs", () => {
    const cdn = "https://cdn.example.com/media/42/";
    expect(resolveMediaUri("a.ts", PLAYLIST, cdn)).toBe(`${cdn}a.ts`);
    expect(resolveMediaUri("hd/a.ts?s=1", PLAYLIST, cdn)).toBe(
      `${cdn}hd/a.ts?s=1`,
    );
    expect(resolveMediaUri("../a.ts", PLAYLIST, cdn)).toBe(
      "https://cdn.example.com/media/a.ts",
    );
    expect(
      resolveMediaUri("a.ts", PLAYLIST, "https://cdn.example.com/get?f="),
    ).toBe("https://cdn.example.com/get?f=a.ts");
  });

  it("leaves absolute and protocol-relative URIs alone", () => {
    const cdn = "https://cdn.example.com/media/";
    expect(resolveMediaUri("https://other.net/a.ts", PLAYLIST, cdn)).toBe(
      "https://other.net/a.ts",
    );
    expect(resolveMediaUri("//other.net/a.ts", PLAYLIST, cdn)).toBe(
      "https://other.net/a.ts",
    );
  });

  it("returns null when the result is not a URL", () => {
    expect(resolveMediaUri("a.ts", PLAYLIST, "not a url/")).toBeNull();
  });
});
