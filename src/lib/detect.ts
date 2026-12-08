// Decides whether a webRequest response is an HLS playlist (plan 3.2).

export interface ResponseInfo {
  url: string;
  statusCode: number;
  responseHeaders?: { name: string; value?: string | undefined }[] | undefined;
}

const PLAYLIST_TYPES = [
  "application/vnd.apple.mpegurl",
  "application/x-mpegurl",
];

export function isPlaylistResponse(r: ResponseInfo): boolean {
  if (r.statusCode !== 200) {
    return false;
  }
  let path: string;
  try {
    path = new URL(r.url).pathname;
  } catch {
    return false;
  }
  if (path.toLowerCase().endsWith(".m3u8")) {
    return true;
  }
  const type = r.responseHeaders
    ?.find((h) => h.name.toLowerCase() === "content-type")
    ?.value?.split(";")[0]
    ?.trim()
    .toLowerCase();
  return type !== undefined && PLAYLIST_TYPES.includes(type);
}
