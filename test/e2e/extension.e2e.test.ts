// End to end in Playwright's Chromium (new headless) with the built, unpacked
// extension: popup -> service worker -> offscreen document -> ffmpeg.wasm ->
// chrome.downloads, against the local fixture server.
//
// The popup is opened as a normal extension page; `?tabId=` tells it which
// tab's detected playlists to show (there is no toolbar to click headless).

import { copyFileSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  chromium,
  type BrowserContext,
  type Page,
  type Worker as ServiceWorker,
} from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Browser } from "wxt/browser";
import {
  audioFrameHashes,
  decodeErrors,
  ensureFixtures,
  ffmpegRemux,
  FIXTURES,
  hasFfmpeg,
  probe,
  ROOT,
  subtitleText,
  subtitleTitles,
  videoFrameHashes,
} from "../helpers/media";
import { startFixtureServer, type FixtureServer } from "../helpers/server";

// Only for type-checking the callbacks below, which run inside the
// extension's service worker, where `chrome` exists.
declare const chrome: typeof Browser;

const EXTENSION = path.join(ROOT, ".output/chrome-mv3");

function canRun(): boolean {
  return (
    existsSync(path.join(EXTENSION, "manifest.json")) &&
    existsSync(chromium.executablePath()) &&
    hasFfmpeg()
  );
}

interface DownloadInfo {
  id: number;
  filename: string;
  state: string;
}

describe.skipIf(!canRun())("extension end to end (Chromium)", () => {
  let server: FixtureServer;
  let ctx: BrowserContext;
  let extensionId = "";
  let downloadedMp4 = "";

  async function sw(): Promise<ServiceWorker> {
    const [current] = ctx.serviceWorkers();
    return current ?? ctx.waitForEvent("serviceworker");
  }

  async function downloads(): Promise<DownloadInfo[]> {
    return (await sw()).evaluate(async () => {
      // search() promises no order; ids grow, so sort by id: oldest first.
      const items = await chrome.downloads.search({});
      return items
        .sort((x, y) => x.id - y.id)
        .map((d) => ({ id: d.id, filename: d.filename, state: d.state }));
    });
  }

  async function offscreenCount(): Promise<number> {
    return (await sw()).evaluate(async () => {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"],
      });
      return contexts.length;
    });
  }

  /**
   * Whether OPFS still holds segments or a finished MP4: a non-recursive
   * removeEntry of a directory only succeeds when it is empty.
   */
  async function storedOutputs(): Promise<string> {
    const page = await ctx.newPage();
    await page.goto(`chrome-extension://${extensionId}/popup.html`);
    const state = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const left: string[] = [];
      for (const name of ["output", "work"]) {
        try {
          await root.removeEntry(name);
        } catch (e) {
          if (!(e instanceof DOMException && e.name === "NotFoundError")) {
            left.push(name);
          }
        }
      }
      return left.length === 0 ? "empty" : `not empty: ${left.join(", ")}`;
    });
    await page.close();
    return state;
  }

  async function badge(): Promise<string> {
    return (await sw()).evaluate(() => chrome.action.getBadgeText({}));
  }

  async function tabIdOf(url: string): Promise<number> {
    const id = await (
      await sw()
    ).evaluate(async (u) => {
      const tabs = await chrome.tabs.query({});
      return tabs.find((t) => t.url === u)?.id ?? -1;
    }, url);
    expect(id).toBeGreaterThanOrEqual(0);
    return id;
  }

  async function popup(tabId?: number): Promise<Page> {
    const page = await ctx.newPage();
    const query = tabId === undefined ? "" : `?tabId=${String(tabId)}`;
    await page.goto(`chrome-extension://${extensionId}/popup.html${query}`);
    return page;
  }

  async function startFromPaste(page: Page, url: string): Promise<void> {
    await page.fill("#paste-url", url);
    await page.click("form.paste button[type=submit]");
    await page.locator("#start").click();
  }

  async function dismiss(page: Page): Promise<void> {
    await page.getByRole("button", { name: "OK" }).click();
    await page.locator("#paste-url").waitFor();
  }

  beforeAll(async () => {
    ensureFixtures();
    server = await startFixtureServer();
    ctx = await chromium.launchPersistentContext("", {
      channel: "chromium",
      headless: true,
      acceptDownloads: true,
      args: [
        `--disable-extensions-except=${EXTENSION}`,
        `--load-extension=${EXTENSION}`,
      ],
    });
    extensionId = new URL((await sw()).url()).host;
  });

  afterAll(async () => {
    await ctx.close();
    await server.close();
  });

  it("downloads a pasted plain playlist as a valid MP4 and closes the offscreen document", async () => {
    const before = (await downloads()).length;
    const page = await popup();
    await startFromPaste(page, `${server.base}/plain/index.m3u8`);
    await page.getByText("Done. The file is in Downloads.").waitFor();
    const after = await downloads();
    expect(after).toHaveLength(before + 1);
    const item = after.find((d) => d.state === "complete");
    if (item === undefined) {
      throw new Error("no completed download");
    }
    const info = probe(item.filename);
    expect(info.streams.map((s) => s.codecName)).toEqual(["h264", "aac"]);
    expect(info.durationSec).toBeGreaterThan(29.9);
    expect(decodeErrors(item.filename)).toBe("");
    downloadedMp4 = item.filename;
    expect(await offscreenCount()).toBe(0);
    expect(await storedOutputs()).toBe("empty");
    expect(await badge()).toBe("");
    await dismiss(page);
    await page.close();
  });

  it.skipIf(!existsSync("/usr/bin/google-chrome"))(
    "the downloaded MP4 plays and seeks in Google Chrome",
    async () => {
      // Playwright's Chromium lacks H.264/AAC; the branded Chrome has them.
      const dir = mkdtempSync(path.join(tmpdir(), "m3u8dl-play-"));
      copyFileSync(downloadedMp4, path.join(dir, "video.mp4"));
      writeFileSync(
        path.join(dir, "play.html"),
        '<video id="v" muted src="video.mp4"></video>',
      );
      const chrome = await chromium.launch({
        channel: "chrome",
        headless: true,
      });
      try {
        const page = await chrome.newPage();
        await page.goto(pathToFileURL(path.join(dir, "play.html")).href);
        const result = await page.evaluate(async () => {
          const v = document.querySelector("video");
          if (v === null) {
            throw new Error("no video element");
          }
          if (v.readyState < 1) {
            await new Promise((resolve, reject) => {
              v.onloadedmetadata = resolve;
              v.onerror = () => {
                reject(new Error(v.error?.message ?? "media error"));
              };
            });
          }
          const seeks: number[] = [];
          for (const t of [15, 29.5]) {
            v.currentTime = t;
            await new Promise((resolve) => {
              v.onseeked = resolve;
            });
            seeks.push(v.currentTime);
          }
          v.currentTime = 0;
          await v.play();
          await new Promise((resolve) => setTimeout(resolve, 500));
          return {
            duration: v.duration,
            width: v.videoWidth,
            seeks,
            advanced: v.currentTime > 0,
            error: v.error?.message ?? null,
          };
        });
        expect(result).toMatchObject({
          width: 640,
          seeks: [15, 29.5],
          advanced: true,
          error: null,
        });
        // An upper bound too: an earlier mux.js version's header duration made
        // Chrome report 47721 s (13:15:21), which a lower bound alone passed.
        expect(result.duration).toBeGreaterThan(29.9);
        expect(result.duration).toBeLessThan(30.5);
      } finally {
        await chrome.close();
      }
    },
  );

  it("downloads an AES-128 playlist without an IV attribute", async () => {
    const before = (await downloads()).length;
    const page = await popup();
    await page.fill("#paste-url", `${server.base}/aes-noiv/index.m3u8`);
    await page.click("form.paste button[type=submit]");
    await page.getByText("AES-128 encrypted").waitFor();
    await page.locator("#start").click();
    await page.getByText("Done.").waitFor();
    const newest = (await downloads()).at(-1);
    expect((await downloads()).length).toBe(before + 1);
    if (newest === undefined) {
      throw new Error("no download");
    }
    expect(decodeErrors(newest.filename)).toBe("");
    await dismiss(page);
    await page.close();
  });

  it("writes nothing and lists the failed segment when one is missing", async () => {
    const before = (await downloads()).length;
    const page = await popup();
    await startFromPaste(page, `${server.base}/broken/plain/index.m3u8`);
    await page.getByText(/Failed: 1 of 8 downloads failed/).waitFor();
    await page.getByText("video segment 5: HTTP 404").waitFor();
    expect(await downloads()).toHaveLength(before);
    expect(await offscreenCount()).toBe(0);
    expect(await badge()).toBe("!");
    await dismiss(page);
    expect(await badge()).toBe("");
    await page.close();
  });

  it("keeps running when the popup closes, shows progress on reopen, and cancels", async () => {
    const before = (await downloads()).length;
    const first = await popup();
    await setConcurrency(first, 1);
    await startFromPaste(first, `${server.base}/slow/plain/index.m3u8`);
    await first.locator(".progress-text").waitFor();
    await first.close();

    const second = await popup();
    await second.getByText(/\d\/8 segments/).waitFor();
    expect(await badge()).toMatch(/^\d+%$/);
    await second.getByRole("button", { name: "Cancel" }).click();
    await second.getByText("Cancelled. No file was written.").waitFor();
    expect(await downloads()).toHaveLength(before);
    expect(await offscreenCount()).toBe(0);
    await dismiss(second);
    await second.close();
  });

  /** Waits for "Done." and returns the newest download's path. */
  async function finished(page: Page, before: number): Promise<string> {
    await page.getByText("Done. The file is in Downloads.").waitFor();
    const all = await downloads();
    expect(all).toHaveLength(before + 1);
    const newest = all.at(-1);
    if (newest?.state !== "complete") {
      throw new Error("no completed download");
    }
    return newest.filename;
  }

  it("converts fMP4/CMAF byte-range playlists with ffmpeg.wasm", async () => {
    const before = (await downloads()).length;
    const page = await popup();
    await startFromPaste(page, `${server.base}/fmp4range/index.m3u8`);
    const file = await finished(page, before);
    const info = probe(file);
    expect(info.streams.map((s) => s.codecName)).toEqual(["h264", "aac"]);
    expect(info.durationSec).toBeGreaterThan(29.5);
    expect(decodeErrors(file)).toBe("");
    await dismiss(page);
    await page.close();
  });

  it("offers separate audio renditions and muxes in the chosen one", async () => {
    const before = (await downloads()).length;
    const page = await popup();
    await page.fill("#paste-url", `${server.base}/sepaudio/index.m3u8`);
    await page.click("form.paste button[type=submit]");
    const audio = page.locator("#audio");
    await audio.waitFor();
    expect(await audio.inputValue()).toBe("1"); // Deutsch is DEFAULT=YES
    await audio.selectOption("0"); // English
    await page.locator("#start").click();
    const file = await finished(page, before);
    expect(probe(file).streams.map((s) => s.codecType)).toEqual([
      "video",
      "audio",
    ]);
    const dir = mkdtempSync(path.join(tmpdir(), "m3u8dl-sep-"));
    const english = path.join(dir, "en.mp4");
    ffmpegRemux(
      path.join(FIXTURES, "sepaudio/video/index.m3u8"),
      english,
      path.join(FIXTURES, "sepaudio/en/index.m3u8"),
    );
    expect(audioFrameHashes(file)).toEqual(audioFrameHashes(english));
    await dismiss(page);
    await page.close();
  });

  it("converts a mid-GOP stream (like the real ones) as the system ffmpeg does", async () => {
    const before = (await downloads()).length;
    const page = await popup();
    await startFromPaste(page, `${server.base}/midgop/index.m3u8`);
    const file = await finished(page, before);
    await dismiss(page);
    await page.close();
    expect(await offscreenCount()).toBe(0);
    expect(await storedOutputs()).toBe("empty");

    const dir = mkdtempSync(path.join(tmpdir(), "m3u8dl-midgop-"));
    const reference = path.join(dir, "reference.mp4");
    ffmpegRemux(path.join(FIXTURES, "midgop/index.m3u8"), reference);
    expect(decodeErrors(file)).toBe("");
    // Same decoded frames. Packet timing is not compared: ffmpeg.wasm is an
    // older ffmpeg than the system's, and their muxers differ in detail.
    expect(videoFrameHashes(file)).toEqual(videoFrameHashes(reference));
    expect(audioFrameHashes(file)).toEqual(audioFrameHashes(reference));
  });

  it("refuses a live playlist before starting", async () => {
    const page = await popup();
    await page.fill("#paste-url", `${server.base}/live/plain/index.m3u8`);
    await page.click("form.paste button[type=submit]");
    await page.getByText(/live streams are not supported/).waitFor();
    expect(await page.locator("#start").count()).toBe(0);
    await page.close();
  });

  it("detects playlists per tab, preselects the best variant, and clears on navigation", async () => {
    const site = await ctx.newPage();
    const masterPage = `${server.base}/index.html?p=master/index.m3u8`;
    await site.goto(masterPage);
    await site.locator("#out").getByText("#EXTM3U").waitFor();
    const tabId = await tabIdOf(masterPage);

    const page = await popup(tabId);
    const view = page.getByRole("button", {
      name: /^View .*master\/index\.m3u8/,
    });
    await view.waitFor();
    expect(await page.locator("ul.detected li").count()).toBe(1);

    // the eye button shows the playlist text, read-only
    await view.click();
    const source = page.locator("#source");
    await source.waitFor();
    expect(await source.inputValue()).toMatch(
      /^#EXTM3U\n[\s\S]*#EXT-X-STREAM-INF/,
    );
    expect(await source.getAttribute("readonly")).not.toBeNull();
    await page.getByRole("button", { name: "< Back" }).click();

    await page
      .getByRole("button", { name: /^Download .*master\/index\.m3u8/ })
      .click();
    const select = page.locator("#variant");
    await select.waitFor();
    expect(await select.inputValue()).toBe("1"); // 800 kb/s, 640x360
    await page.getByText("8 segments").waitFor();
    // the default name falls back from "plain" (not generic) as in urls.fsx
    expect(await page.locator("#filename").inputValue()).toBe("plain.mp4");
    await page.close();

    // a new top-level navigation clears the list
    const plainPage = `${server.base}/index.html?p=low/index.m3u8`;
    await site.goto(plainPage);
    await site.locator("#out").getByText("#EXTM3U").waitFor();
    const again = await popup(tabId);
    await again
      .getByRole("button", { name: /^Download .*low\/index\.m3u8/ })
      .waitFor();
    expect(await again.locator("ul.detected li").count()).toBe(1);

    // another tab sees nothing
    const other = await popup(tabId + 1000);
    await other.getByText(/None detected yet/).waitFor();
    await Promise.all([again.close(), other.close(), site.close()]);
  });

  it("replays the page's request headers (Origin, User-Agent, custom) on the job's requests", async () => {
    // The page comes from a second server (another origin, still loopback so
    // Chrome's local network checks allow the fetch), so its fetch carries
    // Origin; plus a custom header and a User-Agent the extension would not
    // send by itself.
    const pageServer = await startFixtureServer();
    const playlist = `${server.base}/plain/index.m3u8`;
    const pageUrl = `${pageServer.base}/replay.html?p=${encodeURIComponent(playlist)}`;
    const site = await ctx.newPage();
    const cdp = await ctx.newCDPSession(site);
    await cdp.send("Network.setUserAgentOverride", {
      userAgent: "m3u8dl-test-UA",
    });
    await site.goto(pageUrl);
    await site.locator("#out").getByText("#EXTM3U").waitFor();
    const tabId = await tabIdOf(pageUrl);

    const before = server.log.length;
    const page = await popup(tabId);
    await page
      .getByRole("button", { name: /^Download .*plain\/index\.m3u8/ })
      .click();
    const note = page.locator("#replay-headers");
    await note.waitFor();
    expect(await note.textContent()).toMatch(/Origin/);
    await page.locator("#start").click();
    await page.getByText("Done. The file is in Downloads.").waitFor();

    const ours = server.log.slice(before).filter((r) => r.method === "GET");
    const segments = ours.filter((r) => r.path.includes("segment_"));
    expect(segments).toHaveLength(8); // the popup's inspect and the job's own playlist fetch
    expect(
      ours.filter((r) => r.path === "/plain/index.m3u8").length,
    ).toBeGreaterThanOrEqual(2);
    for (const r of ours) {
      expect(r.headers.origin).toBe(pageServer.base);
      expect(r.headers["user-agent"]).toBe("m3u8dl-test-UA");
      expect(r.headers["x-replay-test"]).toBe("yes");
    }
    // the job's rule ends with the job
    const rules = await (
      await sw()
    ).evaluate(() => chrome.declarativeNetRequest.getSessionRules());
    expect(rules).toEqual([]);

    await dismiss(page);
    await Promise.all([page.close(), site.close()]);
    await pageServer.close();
  });

  it("offers the tab's WebVTT files as optional subtitle tracks and muxes in the ticked one", async () => {
    const pageUrl = `${server.base}/index.html?p=plain/index.m3u8&s=subs/en.vtt&s=subs/de.vtt`;
    const site = await ctx.newPage();
    await site.goto(pageUrl);
    await site.locator("#subs").getByText("Hallo").waitFor();
    const tabId = await tabIdOf(pageUrl);

    const page = await popup(tabId);
    // subtitle files are not listed as playlists
    await page
      .getByRole("button", { name: /^Download .*plain\/index\.m3u8/ })
      .click();
    const list = page.locator("#subtitles li");
    await list.first().waitFor();
    expect(await list.count()).toBe(2);
    expect(await page.locator("input.subtitle-pick:checked").count()).toBe(0);

    // the eye button shows the file read-only, without a download button,
    // and Back returns to the opened playlist
    await page.getByRole("button", { name: /^View .*en\.vtt/ }).click();
    const source = page.locator("#source");
    await source.waitFor();
    expect(await source.inputValue()).toMatch(/^WEBVTT\n/);
    expect(await page.getByRole("button", { name: /^Download / }).count()).toBe(
      0,
    );
    await page.getByRole("button", { name: "< Back" }).click();
    await page.locator("#start").waitFor();

    const before = (await downloads()).length;
    await page.getByRole("checkbox", { name: /en\.vtt/ }).check();
    await page.locator("#start").click();
    const file = await finished(page, before);
    expect(probe(file).streams.map((s) => s.codecName)).toEqual([
      "h264",
      "aac",
      "mov_text",
    ]);
    expect(subtitleTitles(file)).toEqual(["en"]);
    // ffmpeg.wasm keeps the cue times too (the first cue is not moved to 0)
    expect(subtitleText(file, 0)).toContain(
      "00:05.000 --> 00:07.000\nHello from the first cue",
    );
    expect(decodeErrors(file)).toBe("");
    await dismiss(page);
    await Promise.all([page.close(), site.close()]);
  });

  async function setConcurrency(page: Page, n: number): Promise<void> {
    // Settings are only editable on the detail view; open a playlist first.
    await page.fill("#paste-url", `${server.base}/plain/index.m3u8`);
    await page.click("form.paste button[type=submit]");
    const input = page.locator("#concurrency");
    await input.fill(String(n));
    await input.dispatchEvent("change");
    await page.getByRole("button", { name: "< Back" }).click();
  }
});
