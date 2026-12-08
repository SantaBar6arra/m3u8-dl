import { describe, expect, it } from "vitest";
import type { Download } from "./remux";
import {
  bytesStillNeeded,
  estimateTotalBytes,
  formatBytes,
  isQuotaError,
  notEnoughSpaceMessage,
} from "./space";

function dl(p: Partial<Download>): Download {
  return {
    name: "x",
    label: "x",
    url: "https://x/x",
    range: null,
    key: null,
    iv: null,
    container: "ts",
    track: "video",
    kind: "segment",
    ...p,
  };
}

describe("estimateTotalBytes", () => {
  it("is exact for byte ranges before anything is downloaded", () => {
    const d = [
      dl({ kind: "init", range: { offset: 0, length: 700 } }),
      dl({ range: { offset: 700, length: 1000 } }),
      dl({ range: { offset: 1700, length: 900 } }),
    ];
    expect(estimateTotalBytes(d, [])).toBe(2600);
  });

  it("extrapolates each track from its own finished segments", () => {
    const d = [
      dl({ kind: "init" }),
      dl({}),
      dl({}),
      dl({}),
      dl({}),
      dl({ track: "audio" }),
      dl({ track: "audio" }),
    ];
    // init 50 exact; video 100 + 300 done, 2 left at avg 200; audio unknown.
    const sizes = [50, 100, 300];
    expect(estimateTotalBytes(d, sizes)).toBe(50 + 400 + 400);
  });

  it("counts nothing for groups with no finished downloads", () => {
    expect(estimateTotalBytes([dl({}), dl({})], [])).toBe(0);
  });
});

describe("bytesStillNeeded", () => {
  it("counts the remaining segments and the MP4", () => {
    expect(bytesStillNeeded(1000, 300)).toBe(700 + 1000);
  });

  it("never counts negative remaining segments", () => {
    expect(bytesStillNeeded(1000, 1200)).toBe(1000);
  });
});

describe("quota errors", () => {
  it("recognizes the DOMException and its message after a worker hop", () => {
    expect(isQuotaError(new DOMException("quota", "QuotaExceededError"))).toBe(
      true,
    );
    expect(
      isQuotaError(
        "The operation failed because it would cause the application to exceed its storage quota.",
      ),
    ).toBe(true);
    expect(isQuotaError(new Error("HTTP 404"))).toBe(false);
  });

  it("says what is needed and what to do", () => {
    expect(formatBytes(4_400_000_000)).toBe("4.4 GB");
    expect(formatBytes(820_000_000)).toBe("820 MB");
    expect(notEnoughSpaceMessage(4_400_000_000, 2_100_000_000)).toBe(
      "Not enough disk space for the extension's temporary files. " +
        "It needs about 4.4 GB more; 2.1 GB is available. " +
        "Free up disk space and try again. Nothing was saved.",
    );
    expect(notEnoughSpaceMessage(null, null)).toMatch(
      /^Not enough disk space.*Free up disk space and try again/,
    );
  });
});
