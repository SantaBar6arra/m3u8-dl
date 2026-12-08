import { describe, expect, it } from "vitest";
import {
  errorMessage,
  isArrayOf,
  isInteger,
  isNullOr,
  isNumber,
  isRecord,
  isString,
} from "./guards";

describe("guards", () => {
  it("isRecord accepts plain objects only", () => {
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord("x")).toBe(false);
  });

  it("number guards reject NaN, infinities and fractions as needed", () => {
    expect(isNumber(1.5)).toBe(true);
    expect(isNumber(Number.NaN)).toBe(false);
    expect(isNumber(Infinity)).toBe(false);
    expect(isInteger(2)).toBe(true);
    expect(isInteger(2.5)).toBe(false);
    expect(isInteger("2")).toBe(false);
  });

  it("isArrayOf and isNullOr compose", () => {
    expect(isArrayOf(["a", "b"], isString)).toBe(true);
    expect(isArrayOf(["a", 1], isString)).toBe(false);
    expect(isNullOr(null, isString)).toBe(true);
    expect(isNullOr(undefined, isString)).toBe(false);
  });

  it("errorMessage handles anything thrown", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
    expect(errorMessage("plain")).toBe("plain");
    expect(errorMessage(42)).toBe("42");
  });
});
