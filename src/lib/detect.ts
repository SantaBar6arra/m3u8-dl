// Decides whether a webRequest response is an HLS playlist (plan 3.2) or a
// WebVTT subtitle file (offered as an optional extra track of a job).

export interface ResponseInfo {
  url: string;
  statusCode: number;
  responseHeaders?: { name: string; value?: string | undefined }[] | undefined;
}

const PLAYLIST_TYPES = [
  "application/vnd.apple.mpegurl",
  "application/x-mpegurl",
];

const SUBTITLE_TYPES = ["text/vtt"];

/** Matches a 200 response by path extension or Content-Type. */
function matches(r: ResponseInfo, extension: string, types: string[]): boolean {
  if (r.statusCode !== 200) {
    return false;
  }
  let path: string;
  try {
    path = new URL(r.url).pathname;
  } catch {
    return false;
  }
  if (path.toLowerCase().endsWith(extension)) {
    return true;
  }
  const type = r.responseHeaders
    ?.find((h) => h.name.toLowerCase() === "content-type")
    ?.value?.split(";")[0]
    ?.trim()
    .toLowerCase();
  return type !== undefined && types.includes(type);
}

export function isPlaylistResponse(r: ResponseInfo): boolean {
  return matches(r, ".m3u8", PLAYLIST_TYPES);
}

export function isSubtitleResponse(r: ResponseInfo): boolean {
  return matches(r, ".vtt", SUBTITLE_TYPES);
}
