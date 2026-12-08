// Small building blocks for hand-written type guards (decision D9). Untrusted
// values (messages, storage reads, caught errors) come in as `unknown` and are
// narrowed with these.

export function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

export function isString(x: unknown): x is string {
  return typeof x === "string";
}

export function isNumber(x: unknown): x is number {
  return typeof x === "number" && Number.isFinite(x);
}

export function isInteger(x: unknown): x is number {
  return Number.isInteger(x);
}

export function isBoolean(x: unknown): x is boolean {
  return typeof x === "boolean";
}

export function isArrayOf<T>(
  x: unknown,
  item: (v: unknown) => v is T,
): x is T[] {
  return Array.isArray(x) && x.every(item);
}

export function isNullOr<T>(
  x: unknown,
  item: (v: unknown) => v is T,
): x is T | null {
  return x === null || item(x);
}

/** Message text of a caught value, whatever was thrown. */
export function errorMessage(e: unknown): string {
  if (e instanceof Error) {
    return e.message;
  }
  if (isString(e)) {
    return e;
  }
  return String(e);
}
