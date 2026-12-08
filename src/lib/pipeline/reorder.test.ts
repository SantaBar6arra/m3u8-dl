import { describe, expect, it } from "vitest";
import { ReorderBuffer } from "./reorder";

describe("ReorderBuffer", () => {
  it("releases strictly in order whatever the put order", async () => {
    const out: number[] = [];
    const buf = new ReorderBuffer<string>((i, v) => {
      out.push(i);
      expect(v).toBe(`v${String(i)}`);
      return Promise.resolve();
    });
    await buf.put(2, "v2");
    await buf.put(1, "v1");
    expect(out).toEqual([]);
    expect(buf.buffered).toBe(2);
    await buf.put(0, "v0");
    expect(out).toEqual([0, 1, 2]);
    expect(buf.nextIndex).toBe(3);
    expect(buf.released).toBe(3);
    expect(buf.buffered).toBe(0);
  });

  it("rejects duplicates and already released indices", async () => {
    const buf = new ReorderBuffer<number>(() => Promise.resolve());
    await buf.put(0, 0);
    await expect(buf.put(0, 0)).rejects.toThrow(/already/);
    await buf.put(2, 2);
    await expect(buf.put(2, 2)).rejects.toThrow(/already/);
  });

  it("never overlaps releases", async () => {
    let active = 0;
    let maxActive = 0;
    const buf = new ReorderBuffer<number>(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 1));
      active--;
    });
    await Promise.all([3, 1, 0, 2, 4].map((i) => buf.put(i, i)));
    expect(maxActive).toBe(1);
    expect(buf.released).toBe(5);
  });

  it("stores undefined values like any other", async () => {
    const seen: (number | undefined)[] = [];
    const buf = new ReorderBuffer<number | undefined>((_, v) => {
      seen.push(v);
      return Promise.resolve();
    });
    await buf.put(0, undefined);
    expect(seen).toEqual([undefined]);
  });
});
