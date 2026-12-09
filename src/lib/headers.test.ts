import { describe, expect, it } from "vitest";
import { isHttpHeader, replayableHeaders, replayRule } from "./headers";

describe("replayableHeaders", () => {
  it("keeps Origin, User-Agent, Referer, Cookie and custom headers", () => {
    expect(
      replayableHeaders([
        { name: "Origin", value: "https://site.example" },
        { name: "User-Agent", value: "UA/1.0" },
        { name: "Referer", value: "https://site.example/watch" },
        { name: "Cookie", value: "a=1; b=2" },
        { name: "X-Token", value: "t" },
        { name: "Accept", value: "*/*" },
      ]).map((h) => h.name),
    ).toEqual([
      "Origin",
      "User-Agent",
      "Referer",
      "Cookie",
      "X-Token",
      "Accept",
    ]);
  });

  it("drops per-request, range and conditional headers", () => {
    expect(
      replayableHeaders([
        { name: "Host", value: "site.example" },
        { name: "Connection", value: "keep-alive" },
        { name: "Content-Length", value: "0" },
        { name: "Range", value: "bytes=0-1" },
        { name: "If-None-Match", value: '"x"' },
        { name: "If-Modified-Since", value: "Tue, 01 Dec 2026 00:00:00 GMT" },
      ]),
    ).toEqual([]);
  });

  it("drops binary, malformed and repeated headers", () => {
    expect(
      replayableHeaders([
        { name: "X-Bin" },
        { name: ":authority", value: "site.example" },
        { name: "Bad Name", value: "x" },
        { name: "X-Split", value: "a\r\nInjected: 1" },
        { name: "X-Dup", value: "first" },
        { name: "x-dup", value: "second" },
      ]),
    ).toEqual([{ name: "X-Dup", value: "first" }]);
    expect(replayableHeaders(undefined)).toEqual([]);
  });
});

describe("replayRule", () => {
  const headers = [
    { name: "Origin", value: "https://site.example" },
    { name: "User-Agent", value: "UA/1.0" },
  ];

  it("sets the headers on the extension's own requests outside tabs", () => {
    expect(replayRule(1, headers, { kind: "job" }, "extid")).toEqual({
      id: 1,
      priority: 1,
      action: {
        type: "modifyHeaders",
        requestHeaders: [
          { header: "Origin", operation: "set", value: "https://site.example" },
          { header: "User-Agent", operation: "set", value: "UA/1.0" },
        ],
      },
      condition: {
        initiatorDomains: ["extid"],
        tabIds: [-1],
        resourceTypes: ["xmlhttprequest", "other"],
      },
    });
  });

  it("limits a playlist rule to its exact URL, above the job rule", () => {
    const url = "https://cdn.example/a/index.m3u8?t=1";
    const rule = replayRule(7, headers, { kind: "url", url }, "extid");
    expect(rule?.priority).toBe(2);
    expect(rule?.condition.urlFilter).toBe(`|${url}|`);
    expect(rule?.condition.isUrlFilterCaseSensitive).toBe(true);
  });

  it("is null without headers", () => {
    expect(replayRule(1, [], { kind: "job" }, "extid")).toBeNull();
  });
});

describe("isHttpHeader", () => {
  it("accepts name/value strings only", () => {
    expect(isHttpHeader({ name: "A", value: "b" })).toBe(true);
    expect(isHttpHeader({ name: "A" })).toBe(false);
    expect(isHttpHeader("A: b")).toBe(false);
  });
});
