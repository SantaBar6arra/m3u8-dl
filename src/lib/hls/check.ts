import type { MediaPlaylist } from "./types";

/**
 * Reasons this media playlist cannot be downloaded. ffmpeg handles fMP4,
 * byte ranges and discontinuities; live streams and non-AES-128 encryption
 * (SAMPLE-AES, DRM) remain out of reach.
 * Empty means it is supported.
 */
export function unsupportedFeatures(media: MediaPlaylist): string[] {
  const problems: string[] = [];
  if (media.segments.length === 0) {
    problems.push("the playlist has no segments");
  }
  if (!media.endList) {
    problems.push("live streams are not supported (no #EXT-X-ENDLIST)");
  }
  if (
    media.segments.some((s) => s.key.method === "UNSUPPORTED") ||
    media.maps.some((m) => m.key.method === "UNSUPPORTED")
  ) {
    problems.push(
      "unsupported encryption (only METHOD=AES-128 with identity keys)",
    );
  }
  // RFC 8216 4.3.2.5: an encrypted init section needs an explicit IV.
  if (media.maps.some((m) => m.key.method === "AES-128" && m.key.iv === null)) {
    problems.push("an encrypted #EXT-X-MAP has no IV");
  }
  return problems;
}

export function isEncrypted(media: MediaPlaylist): boolean {
  return media.segments.some((s) => s.key.method !== "NONE");
}

export function totalDuration(media: MediaPlaylist): number {
  return media.segments.reduce((sum, s) => sum + s.durationSec, 0);
}
