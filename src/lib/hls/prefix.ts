// Optional URL prefix for a media playlist's relative segment and #EXT-X-MAP
// URIs, for playlists whose relative entries do not live next to the
// playlist (e.g. the playlist comes from an API endpoint, the segments from a
// CDN). The prefix is prepended as text, so it can end in a folder ("/") or
// in a query ("?file="). Absolute URIs are never changed.

/** Has a scheme (`https:`) or is protocol-relative (`//host/...`). */
export function isAbsoluteUri(uri: string): boolean {
  return uri.startsWith("//") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(uri);
}

/** Why `prefix` cannot be used, or null if it can. Trim it first. */
export function uriPrefixProblem(prefix: string): string | null {
  if (!URL.canParse(prefix)) {
    return "the URL prefix must be an absolute URL (https://...)";
  }
  const { protocol } = new URL(prefix);
  return protocol === "http:" || protocol === "https:"
    ? null
    : "the URL prefix must start with http:// or https://";
}

/** Trimmed prefix, or null when the field is empty. */
export function normalizeUriPrefix(prefix: string | null): string | null {
  const p = prefix?.trim() ?? "";
  return p === "" ? null : p;
}

/**
 * Resolves a segment or #EXT-X-MAP URI: `prefix + uri` when a prefix is
 * given and the URI is relative, else against the playlist URL. Null if the
 * result is not a valid URL.
 */
export function resolveMediaUri(
  uri: string,
  playlistUrl: string,
  prefix: string | null,
): string | null {
  const [input, base] =
    prefix === null || isAbsoluteUri(uri)
      ? [uri, playlistUrl]
      : [prefix + uri, undefined];
  try {
    return new URL(input, base).href;
  } catch {
    return null;
  }
}
