// HLS AES-128 (RFC 8216 5.2): AES-128-CBC with PKCS7 padding over the whole
// segment. WebCrypto's AES-CBC removes the padding itself.

import type { Aes128Key, Segment } from "../hls/types";
import { BadDataError, FatalError } from "../net/retry";

export type FetchKey = (
  url: string,
  signal: AbortSignal,
) => Promise<Uint8Array<ArrayBuffer>>;

/** One fetch per key URI, shared by all segments. Failed entries are evicted. */
export class KeyCache {
  private readonly keys = new Map<string, Promise<CryptoKey>>();
  private readonly fetchKey: FetchKey;

  constructor(fetchKey: FetchKey) {
    this.fetchKey = fetchKey;
  }

  get(uri: string, signal: AbortSignal): Promise<CryptoKey> {
    const cached = this.keys.get(uri);
    if (cached !== undefined) {
      return cached;
    }
    const loading = this.load(uri, signal);
    this.keys.set(uri, loading);
    loading.catch(() => {
      if (this.keys.get(uri) === loading) {
        this.keys.delete(uri);
      }
    });
    return loading;
  }

  private async load(uri: string, signal: AbortSignal): Promise<CryptoKey> {
    const raw = await this.fetchKey(uri, signal);
    if (raw.byteLength !== 16) {
      throw new FatalError(
        `the AES-128 key is ${String(raw.byteLength)} bytes, expected 16`,
      );
    }
    return crypto.subtle.importKey("raw", raw, { name: "AES-CBC" }, false, [
      "decrypt",
    ]);
  }
}

/**
 * The IV for a segment: the key tag's IV, or else the segment's media
 * sequence number as a 128-bit big-endian integer.
 */
export function ivFor(
  segment: Pick<Segment, "sequence">,
  key: Aes128Key,
): Uint8Array<ArrayBuffer> {
  if (key.iv !== null) {
    return key.iv;
  }
  const iv = new Uint8Array(16);
  new DataView(iv.buffer).setBigUint64(8, BigInt(segment.sequence));
  return iv;
}

export async function decryptSegment(
  data: Uint8Array<ArrayBuffer>,
  key: CryptoKey,
  iv: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-CBC", iv },
      key,
      data,
    );
    return new Uint8Array(plain);
  } catch {
    throw new BadDataError(
      "AES-128 decryption failed (wrong key or truncated segment)",
    );
  }
}
