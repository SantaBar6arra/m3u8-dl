// Pure text formatting for the popup.

export function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Seconds as m:ss, or h:mm:ss from one hour. */
export function duration(sec: number): string {
  const s = Math.round(sec);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return hh > 0
    ? `${String(hh)}:${String(mm).padStart(2, "0")}:${ss}`
    : `${String(mm)}:${ss}`;
}

/** Host and path only; the input unchanged if it is not a URL. */
export function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`;
  } catch {
    return url;
  }
}

export function variantLabel(v: {
  resolution: string | null;
  bandwidth: number;
  codecs: string;
}): string {
  return [
    v.resolution ?? "?",
    `${String(Math.round(v.bandwidth / 1000))} kb/s`,
    v.codecs,
  ]
    .filter((s) => s !== "")
    .join(", ");
}

/** The rendition name, plus the language when the name does not show it. */
export function audioLabel(a: {
  name: string;
  language: string | null;
}): string {
  return a.language === null || a.name.includes(a.language)
    ? a.name
    : `${a.name} (${a.language})`;
}
