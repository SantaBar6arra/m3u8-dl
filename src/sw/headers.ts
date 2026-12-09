// Installs and removes the declarativeNetRequest session rules that replay a
// page's request headers on the extension's own requests (lib/headers.ts).
// Session rules survive service worker restarts but not a browser or
// extension restart.

import { browser } from "wxt/browser";
import { replayRule, type HttpHeader, type ReplayScope } from "../lib/headers";

/** The rule for the running job; playlist rules use random ids above it. */
const JOB_RULE_ID = 1;

/** Playlist rules made by this service worker instance, still in use. */
const live = new Set<number>();

async function install(
  id: number,
  headers: readonly HttpHeader[],
  scope: ReplayScope,
): Promise<void> {
  const rule = replayRule(id, headers, scope, browser.runtime.id);
  await browser.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [id],
    addRules: rule === null ? [] : [rule],
  });
}

async function remove(id: number): Promise<void> {
  await browser.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [id],
  });
}

/** Replays `headers` on every request of the job about to start. */
export function setJobHeaders(headers: readonly HttpHeader[]): Promise<void> {
  return install(JOB_RULE_ID, headers, { kind: "job" });
}

export function clearJobHeaders(): Promise<void> {
  return remove(JOB_RULE_ID);
}

/** Runs `fn` (which fetches `url`) with `headers` replayed on that URL. */
export async function withPlaylistHeaders<T>(
  url: string,
  headers: readonly HttpHeader[],
  fn: () => Promise<T>,
): Promise<T> {
  if (headers.length === 0) {
    return fn();
  }
  let id: number;
  do {
    id = JOB_RULE_ID + 1 + Math.floor(Math.random() * 1_000_000_000);
  } while (live.has(id));
  live.add(id);
  try {
    await install(id, headers, { kind: "url", url });
    return await fn();
  } finally {
    live.delete(id);
    await remove(id).catch(() => undefined);
  }
}

/**
 * Removes playlist rules left by an earlier service worker instance, and the
 * job rule unless a job is still running.
 */
export async function removeStaleRules(jobRunning: boolean): Promise<void> {
  const rules = await browser.declarativeNetRequest.getSessionRules();
  const stale = rules
    .map((r) => r.id)
    .filter((id) => (id === JOB_RULE_ID ? !jobRunning : !live.has(id)));
  if (stale.length > 0) {
    await browser.declarativeNetRequest.updateSessionRules({
      removeRuleIds: stale,
    });
  }
}
