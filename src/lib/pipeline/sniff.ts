// Cheap checks that a download is the media it should be, not an HTML
// error page, a truncated file or the result of a wrong AES key.

const PACKET = 188;
const SYNC = 0x47;

/**
 * Cheap sanity check that bytes are whole MPEG-TS packets: non-empty, a
 * multiple of 188 bytes, sync byte at the start of the first two packets.
 * Catches truncated downloads, HTML error pages served with 200, and wrong
 * AES keys.
 */
export function looksLikeMpegTs(b: Uint8Array): boolean {
  if (b.byteLength === 0 || b.byteLength % PACKET !== 0) {
    return false;
  }
  if (b[0] !== SYNC) {
    return false;
  }
  return b.byteLength === PACKET || b[PACKET] === SYNC;
}

/** Top-level boxes an fMP4/CMAF init section or segment can start with. */
const MP4_FIRST_BOXES = [
  "ftyp",
  "styp",
  "moof",
  "moov",
  "sidx",
  "prft",
  "emsg",
];

/** Starts with a plausible ISO BMFF box: a known type and a sane size. */
export function looksLikeMp4(b: Uint8Array): boolean {
  if (b.byteLength < 8) {
    return false;
  }
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const size = view.getUint32(0);
  const type = String.fromCharCode(
    view.getUint8(4),
    view.getUint8(5),
    view.getUint8(6),
    view.getUint8(7),
  );
  const sizeOk = size === 1 || (size >= 8 && size <= b.byteLength);
  return sizeOk && MP4_FIRST_BOXES.includes(type);
}

/**
 * Packed audio (RFC 8216 3.4): an ID3 tag, or an ADTS/MPEG audio frame sync
 * (11 set bits), or an AC-3/E-AC-3 sync word.
 */
export function looksLikePackedAudio(b: Uint8Array): boolean {
  const [b0, b1, b2] = b;
  if (b0 === undefined || b1 === undefined || b2 === undefined) {
    return false;
  }
  const id3 = b0 === 0x49 && b1 === 0x44 && b2 === 0x33; // "ID3"
  const frameSync = b0 === 0xff && (b1 & 0xe0) === 0xe0;
  const ac3 = b0 === 0x0b && b1 === 0x77;
  return id3 || frameSync || ac3;
}

/**
 * A WebVTT file: "WEBVTT" (after an optional UTF-8 BOM) followed by the end
 * of the file, a space, a tab or a line break (WebVTT spec, 4.1).
 */
export function looksLikeWebVtt(b: Uint8Array): boolean {
  const start = b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? 3 : 0;
  const head = new TextDecoder().decode(b.subarray(start, start + 7));
  return /^WEBVTT(?:$|[ \t\r\n])/.test(head);
}

export function looksLike(
  container: "ts" | "mp4" | "audio" | "vtt",
  b: Uint8Array,
): boolean {
  switch (container) {
    case "vtt":
      return looksLikeWebVtt(b);
    case "ts":
      return looksLikeMpegTs(b);
    case "mp4":
      return looksLikeMp4(b);
    case "audio":
      return looksLikePackedAudio(b);
  }
}
