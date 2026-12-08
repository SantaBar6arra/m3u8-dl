// Output file names (plan 3.8, decision D5).

const MAX_BASE_LENGTH = 120;

// Folder names that say nothing about the video.
const GENERIC =
  /^(hls|video|videos|media|stream|streams|playlist|playlists|master|index|output|vod|audio|v\d*|\d+p?|[0-9a-f]{12,}|[0-9a-f-]{32,36})$/i;

/**
 * Safe download file name ending in .mp4: no path separators, reserved
 * characters or control characters, whitespace collapsed, at most 120
 * characters before the extension.
 */
export function sanitizeFilename(name: string): string {
  let base = Array.from(name, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    return code < 0x20 || code === 0x7f || '\\/:*?"<>|'.includes(ch) ? " " : ch;
  }).join("");
  base = base.replace(/\s+/g, " ").trim();
  base = base.replace(/\.mp4$/i, "").trim();
  base = base.replace(/^[.\s]+|[.\s]+$/g, "");
  base = Array.from(base).slice(0, MAX_BASE_LENGTH).join("").trim();
  return `${base === "" ? "video" : base}.mp4`;
}

function parentFolder(playlistUrl: string): string | null {
  let path: string;
  try {
    path = new URL(playlistUrl).pathname;
  } catch {
    return null;
  }
  const parts = path.split("/").filter((p) => p !== "");
  const folder = parts.at(-2);
  if (folder === undefined) {
    return null;
  }
  try {
    return decodeURIComponent(folder);
  } catch {
    return folder;
  }
}

/**
 * The playlist's parent folder name (what urls.fsx uses), unless it is empty
 * or generic; then the tab title; then "video".
 */
export function defaultFilename(
  playlistUrl: string,
  tabTitle: string | null,
): string {
  const folder = parentFolder(playlistUrl)?.trim() ?? "";
  if (folder !== "" && !GENERIC.test(folder)) {
    return sanitizeFilename(folder);
  }
  return sanitizeFilename(tabTitle ?? "");
}
