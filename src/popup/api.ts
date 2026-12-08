// Request/response to the service worker (channel 1 in the plan).

import { browser } from "wxt/browser";
import type { PopupRequest } from "../messages/popup";

/** Sends `req` and narrows the reply with `guard`; anything else throws. */
export async function request<T>(
  req: PopupRequest,
  guard: (x: unknown) => x is T,
): Promise<T> {
  const res: unknown = await browser.runtime.sendMessage(req);
  if (guard(res)) {
    return res;
  }
  throw new Error(
    typeof res === "object" && res !== null && "reason" in res
      ? String(res.reason)
      : "unexpected response from the service worker",
  );
}
