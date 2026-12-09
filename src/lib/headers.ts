// Replaying the page's request headers. The service worker captures the
// headers of the request that fetched a playlist (webRequest, with
// extraHeaders so Origin, Referer and Cookie are visible) and sets them again
// on the extension's own requests with declarativeNetRequest session rules,
// because fetch() may not set Origin, Referer, User-Agent or Cookie itself.
// Pure: builds the rules, does not install them.

import type { Browser } from "wxt/browser";
import { isRecord, isString } from "./guards";

export interface HttpHeader {
  name: string;
  value: string;
}

export function isHttpHeader(x: unknown): x is HttpHeader {
  return isRecord(x) && isString(x.name) && isString(x.value);
}

/**
 * Not replayed: framing and connection headers the network stack sets per
 * request, Range (the pipeline sets its own for byte ranges) and
 * conditional headers (a 304 would fail the job).
 */
const NOT_REPLAYED = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-connection",
  "proxy-authorization",
  "content-length",
  "transfer-encoding",
  "te",
  "trailer",
  "upgrade",
  "range",
  "if-range",
  "if-match",
  "if-none-match",
  "if-modified-since",
  "if-unmodified-since",
]);

/** RFC 9110 token; also excludes HTTP/2 pseudo-headers such as `:path`. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/**
 * The headers worth replaying, from a webRequest header list: textual,
 * well-formed, not in NOT_REPLAYED, first occurrence of each name kept.
 */
export function replayableHeaders(
  raw: readonly { name: string; value?: string | undefined }[] | undefined,
): HttpHeader[] {
  const out: HttpHeader[] = [];
  const seen = new Set<string>();
  for (const { name, value } of raw ?? []) {
    const key = name.toLowerCase();
    if (
      value === undefined ||
      !HEADER_NAME.test(name) ||
      /[\r\n\0]/.test(value) ||
      NOT_REPLAYED.has(key) ||
      seen.has(key)
    ) {
      continue;
    }
    seen.add(key);
    out.push({ name, value });
  }
  return out;
}

/** Which of the extension's requests a rule changes. */
export type ReplayScope =
  /** Every request while a job runs (playlists, keys, segments). */
  | { kind: "job" }
  /** One playlist fetched for the popup; outranks the job rule. */
  | { kind: "url"; url: string };

/**
 * A session rule that sets `headers` on the extension's own requests (made
 * by the extension, outside any tab: the service worker and the offscreen
 * document). Null when there is nothing to set.
 */
export function replayRule(
  id: number,
  headers: readonly HttpHeader[],
  scope: ReplayScope,
  extensionId: string,
): Browser.declarativeNetRequest.Rule | null {
  if (headers.length === 0) {
    return null;
  }
  const condition: Browser.declarativeNetRequest.RuleCondition = {
    initiatorDomains: [extensionId],
    tabIds: [-1], // tabs.TAB_ID_NONE
    resourceTypes: ["xmlhttprequest", "other"],
  };
  if (scope.kind === "url") {
    condition.urlFilter = `|${scope.url}|`;
    condition.isUrlFilterCaseSensitive = true;
  }
  return {
    id,
    priority: scope.kind === "url" ? 2 : 1,
    action: {
      type: "modifyHeaders",
      requestHeaders: headers.map((h) => ({
        header: h.name,
        operation: "set",
        value: h.value,
      })),
    },
    condition,
  };
}
