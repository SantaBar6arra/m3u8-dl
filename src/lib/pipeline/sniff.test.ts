import { describe, expect, it } from "vitest";
import { looksLikeMp4, looksLikeMpegTs, looksLikePackedAudio } from "./sniff";

function packets(n: number): Uint8Array {
  const b = new Uint8Array(188 * n);
  for (let i = 0; i < n; i++) {
    b[i * 188] = 0x47;
  }
  return b;
}

describe("looksLikeMpegTs", () => {
  it("accepts whole packets", () => {
    expect(looksLikeMpegTs(packets(1))).toBe(true);
    expect(looksLikeMpegTs(packets(5))).toBe(true);
  });

  it("rejects empty, truncated and wrong sync bytes", () => {
    expect(looksLikeMpegTs(new Uint8Array(0))).toBe(false);
    expect(looksLikeMpegTs(packets(3).slice(0, 500))).toBe(false);
    const bad = packets(2);
    bad[188] = 0;
    expect(looksLikeMpegTs(bad)).toBe(false);
    expect(
      looksLikeMpegTs(new TextEncoder().encode("<html>".padEnd(188))),
    ).toBe(false);
  });
});

describe("looksLikeMp4", () => {
  function box(type: string, size = 16): Uint8Array {
    const b = new Uint8Array(Math.max(size, 8));
    new DataView(b.buffer).setUint32(0, size);
    b.set(new TextEncoder().encode(type), 4);
    return b;
  }

  it("accepts init sections and fragments", () => {
    for (const t of ["ftyp", "styp", "moof", "sidx", "emsg"]) {
      expect(looksLikeMp4(box(t))).toBe(true);
    }
  });

  it("rejects HTML, MPEG-TS and impossible sizes", () => {
    expect(looksLikeMp4(new TextEncoder().encode("<html><body>"))).toBe(false);
    expect(looksLikeMp4(packets(1))).toBe(false);
    expect(looksLikeMp4(box("moof", 4))).toBe(false);
    expect(looksLikeMp4(box("moof", 1000).slice(0, 16))).toBe(false);
  });
});

describe("looksLikePackedAudio", () => {
  it("accepts ID3, ADTS and AC-3 starts; rejects HTML", () => {
    expect(looksLikePackedAudio(Uint8Array.from([0x49, 0x44, 0x33, 4]))).toBe(
      true,
    );
    expect(looksLikePackedAudio(Uint8Array.from([0xff, 0xf1, 0x50]))).toBe(
      true,
    );
    expect(looksLikePackedAudio(Uint8Array.from([0x0b, 0x77, 0]))).toBe(true);
    expect(looksLikePackedAudio(new TextEncoder().encode("<html>"))).toBe(
      false,
    );
  });
});
