// Pure M3U8 parser (RFC 8216): no I/O, runs in any context. Unknown tags are
// ignored. Only what the pipeline needs is extracted.

import type {
  AudioRendition,
  ByteRange,
  InitSection,
  KeyInfo,
  MasterPlaylist,
  MediaPlaylist,
  ParseResult,
  Segment,
  Variant,
} from "./types";
import { resolveMediaUri } from "./prefix";

/** Parses `KEY=value,KEY="quoted, value"` into a map. Quotes are removed. */
export function parseAttributeList(s: string): Map<string, string> {
  const out = new Map<string, string>();
  let i = 0;
  while (i < s.length) {
    const eq = s.indexOf("=", i);
    if (eq === -1) {
      break;
    }
    const name = s.slice(i, eq).trim();
    let value: string;
    let next: number;
    if (s[eq + 1] === '"') {
      const close = s.indexOf('"', eq + 2);
      const end = close === -1 ? s.length : close;
      value = s.slice(eq + 2, end);
      const comma = s.indexOf(",", end);
      next = comma === -1 ? s.length : comma + 1;
    } else {
      const comma = s.indexOf(",", eq + 1);
      const end = comma === -1 ? s.length : comma;
      value = s.slice(eq + 1, end).trim();
      next = end + 1;
    }
    if (name !== "") {
      out.set(name.toUpperCase(), value);
    }
    i = next;
  }
  return out;
}

/** `0x` + up to 32 hex digits -> 16 bytes, big-endian. Null if malformed. */
export function parseIv(s: string): Uint8Array<ArrayBuffer> | null {
  const m = /^0[xX]([0-9a-fA-F]{1,32})$/.exec(s);
  const hex = m?.[1];
  if (hex === undefined) {
    return null;
  }
  const padded = hex.padStart(32, "0");
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    out[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const BOM = String.fromCharCode(0xfeff);

function resolve(uri: string, base: string): string | null {
  try {
    return new URL(uri, base).href;
  } catch {
    return null;
  }
}

function tagValue(line: string, tag: string): string | null {
  return line.startsWith(`${tag}:`) ? line.slice(tag.length + 1) : null;
}

function parseKey(attrs: string, base: string): KeyInfo {
  const a = parseAttributeList(attrs);
  const method = a.get("METHOD") ?? "";
  if (method === "NONE") {
    return { method: "NONE" };
  }
  const keyFormat = a.get("KEYFORMAT");
  if (
    method !== "AES-128" ||
    (keyFormat !== undefined && keyFormat !== "identity")
  ) {
    return { method: "UNSUPPORTED", raw: attrs };
  }
  const uri = a.get("URI");
  const url = uri === undefined ? null : resolve(uri, base);
  if (url === null) {
    return { method: "UNSUPPORTED", raw: attrs };
  }
  const ivText = a.get("IV");
  if (ivText === undefined) {
    return { method: "AES-128", uri: url, iv: null };
  }
  const iv = parseIv(ivText);
  return iv === null
    ? { method: "UNSUPPORTED", raw: attrs }
    : { method: "AES-128", uri: url, iv };
}

/** `<length>[@<offset>]`; without an offset, the range follows `prevEnd`. */
export function parseByteRange(
  s: string,
  prevEnd: number | null,
): ByteRange | null {
  const m = /^(\d+)(?:@(\d+))?$/.exec(s.trim());
  if (m?.[1] === undefined) {
    return null;
  }
  const offset = m[2] === undefined ? prevEnd : Number(m[2]);
  return offset === null ? null : { offset, length: Number(m[1]) };
}

function parseResolution(s: string | undefined): Variant["resolution"] {
  const m = s === undefined ? null : /^(\d+)x(\d+)$/i.exec(s);
  if (!m?.[1] || !m[2]) {
    return null;
  }
  return { width: Number(m[1]), height: Number(m[2]) };
}

function parseMaster(lines: string[], url: string): ParseResult {
  const variants: Variant[] = [];
  const audio: AudioRendition[] = [];
  let pending: Map<string, string> | null = null;
  for (const line of lines) {
    const inf = tagValue(line, "#EXT-X-STREAM-INF");
    if (inf !== null) {
      pending = parseAttributeList(inf);
      continue;
    }
    const media = tagValue(line, "#EXT-X-MEDIA");
    if (media !== null) {
      const a = parseAttributeList(media);
      const groupId = a.get("GROUP-ID");
      const uri = a.get("URI");
      if (a.get("TYPE") === "AUDIO" && uri !== undefined && groupId) {
        const audioUrl = resolve(uri, url);
        if (audioUrl === null) {
          return { ok: false, error: `invalid audio URI: ${uri}` };
        }
        audio.push({
          groupId,
          name: a.get("NAME") ?? a.get("LANGUAGE") ?? groupId,
          language: a.get("LANGUAGE") ?? null,
          isDefault: a.get("DEFAULT") === "YES",
          url: audioUrl,
        });
      }
      continue;
    }
    if (line.startsWith("#") || pending === null) {
      continue;
    }
    const variantUrl = resolve(line, url);
    if (variantUrl === null) {
      return { ok: false, error: `invalid variant URI: ${line}` };
    }
    const codecs = pending.get("CODECS");
    variants.push({
      url: variantUrl,
      bandwidth: Number(pending.get("BANDWIDTH") ?? "0") || 0,
      resolution: parseResolution(pending.get("RESOLUTION")),
      codecs:
        codecs === undefined
          ? []
          : codecs
              .split(",")
              .map((c) => c.trim())
              .filter((c) => c !== ""),
      audioGroup: pending.get("AUDIO") ?? null,
    });
    pending = null;
  }
  const playlist: MasterPlaylist = {
    kind: "master",
    url,
    variants,
    audio,
  };
  return { ok: true, playlist };
}

function parseMedia(
  lines: string[],
  url: string,
  uriPrefix: string | null,
): ParseResult {
  const segments: Segment[] = [];
  let mediaSequence = 0;
  let key: KeyInfo = { method: "NONE" };
  let duration = 0;
  let discontinuity = false;
  let endList = false;
  const maps: InitSection[] = [];
  let range: ByteRange | null = null;
  /** Where the last byte range ended, per resource URL. */
  const rangeEnds = new Map<string, number>();
  let pendingRange: string | null = null;
  for (const line of lines) {
    if (line.startsWith("#")) {
      const seq = tagValue(line, "#EXT-X-MEDIA-SEQUENCE");
      const extinf = tagValue(line, "#EXTINF");
      const keyAttrs = tagValue(line, "#EXT-X-KEY");
      if (seq !== null) {
        mediaSequence = Number.parseInt(seq, 10) || 0;
      } else if (extinf !== null) {
        duration = Number.parseFloat(extinf) || 0;
      } else if (keyAttrs !== null) {
        key = parseKey(keyAttrs, url);
      } else if (line === "#EXT-X-DISCONTINUITY") {
        discontinuity = true;
      } else if (line === "#EXT-X-ENDLIST") {
        endList = true;
      } else if (line.startsWith("#EXT-X-MAP:")) {
        const a = parseAttributeList(line.slice("#EXT-X-MAP:".length));
        const uri = a.get("URI");
        const mapUrl =
          uri === undefined ? null : resolveMediaUri(uri, url, uriPrefix);
        if (mapUrl === null) {
          return { ok: false, error: `invalid #EXT-X-MAP: ${line}` };
        }
        const br = a.get("BYTERANGE");
        // A map's BYTERANGE must carry an offset (RFC 8216 4.3.2.5).
        const mapRange = br === undefined ? null : parseByteRange(br, null);
        if (br !== undefined && mapRange === null) {
          return { ok: false, error: `invalid #EXT-X-MAP BYTERANGE: ${br}` };
        }
        maps.push({ url: mapUrl, range: mapRange, key });
      } else {
        const br = tagValue(line, "#EXT-X-BYTERANGE");
        if (br !== null) {
          pendingRange = br;
        }
      }
      continue;
    }
    const segUrl = resolveMediaUri(line, url, uriPrefix);
    if (segUrl === null) {
      return { ok: false, error: `invalid segment URI: ${line}` };
    }
    if (pendingRange !== null) {
      range = parseByteRange(pendingRange, rangeEnds.get(segUrl) ?? null);
      if (range === null) {
        return {
          ok: false,
          error: `invalid #EXT-X-BYTERANGE: ${pendingRange}`,
        };
      }
      rangeEnds.set(segUrl, range.offset + range.length);
      pendingRange = null;
    }
    const index = segments.length;
    segments.push({
      index,
      sequence: mediaSequence + index,
      url: segUrl,
      durationSec: duration,
      key,
      discontinuityBefore: discontinuity,
      range,
      map: maps.length === 0 ? null : maps.length - 1,
    });
    duration = 0;
    discontinuity = false;
    range = null;
  }
  const playlist: MediaPlaylist = {
    kind: "media",
    url,
    segments,
    endList,
    maps,
  };
  return { ok: true, playlist };
}

/**
 * `uriPrefix`, if given, is prepended to relative segment and #EXT-X-MAP URIs
 * of a media playlist instead of resolving them against `playlistUrl` (see
 * prefix.ts). Keys and master playlist entries still use `playlistUrl`.
 */
export function parsePlaylist(
  text: string,
  playlistUrl: string,
  uriPrefix: string | null = null,
): ParseResult {
  if (!URL.canParse(playlistUrl)) {
    return { ok: false, error: `invalid playlist URL: ${playlistUrl}` };
  }
  const lines = (text.startsWith(BOM) ? text.slice(1) : text)
    .split(/\r?\n|\r/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
  if (lines[0] !== "#EXTM3U") {
    return { ok: false, error: "not an M3U8 playlist (no #EXTM3U header)" };
  }
  const body = lines.slice(1);
  return body.some((l) => l.startsWith("#EXT-X-STREAM-INF:"))
    ? parseMaster(body, playlistUrl)
    : parseMedia(body, playlistUrl, uriPrefix);
}
