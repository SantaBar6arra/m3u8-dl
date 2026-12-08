export type KeyInfo =
  | { method: "NONE" }
  | { method: "AES-128"; uri: string; iv: Uint8Array<ArrayBuffer> | null }
  /** SAMPLE-AES, DRM key formats, or a malformed AES-128 tag. */
  | { method: "UNSUPPORTED"; raw: string };

export type Aes128Key = Extract<KeyInfo, { method: "AES-128" }>;

/** #EXT-X-BYTERANGE / BYTERANGE attribute, with the offset resolved. */
export interface ByteRange {
  offset: number;
  length: number;
}

/** An #EXT-X-MAP media initialization section (fMP4/CMAF). */
export interface InitSection {
  /** Absolute, resolved against the playlist URL. */
  url: string;
  range: ByteRange | null;
  /** The key in effect where the tag appears (RFC 8216 4.3.2.5). */
  key: KeyInfo;
}

export interface Segment {
  /** 0-based position, used for ordering. */
  index: number;
  /** EXT-X-MEDIA-SEQUENCE + index, used for the default AES IV. */
  sequence: number;
  /** Absolute, resolved against the playlist URL. */
  url: string;
  durationSec: number;
  key: KeyInfo;
  discontinuityBefore: boolean;
  range: ByteRange | null;
  /** Index into MediaPlaylist.maps of the init section in effect, if any. */
  map: number | null;
}

export interface MediaPlaylist {
  kind: "media";
  url: string;
  segments: Segment[];
  endList: boolean;
  /** Every #EXT-X-MAP, in playlist order. Non-empty means fMP4 segments. */
  maps: InitSection[];
}

export interface Variant {
  /** Absolute, resolved against the master playlist URL. */
  url: string;
  bandwidth: number;
  resolution: { width: number; height: number } | null;
  codecs: string[];
  audioGroup: string | null;
}

/** An #EXT-X-MEDIA TYPE=AUDIO rendition that has its own playlist. */
export interface AudioRendition {
  groupId: string;
  name: string;
  language: string | null;
  isDefault: boolean;
  /** Absolute, resolved against the master playlist URL. */
  url: string;
}

export interface MasterPlaylist {
  kind: "master";
  url: string;
  variants: Variant[];
  /** Audio renditions with a URI; ones without one are muxed in the video. */
  audio: AudioRendition[];
}

export type Playlist = MediaPlaylist | MasterPlaylist;

export type ParseResult =
  { ok: true; playlist: Playlist } | { ok: false; error: string };
