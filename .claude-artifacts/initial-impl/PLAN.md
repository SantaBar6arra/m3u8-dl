# Plan: HLS to MP4 Chrome extension (initial implementation)

> **Superseded part (2026-12-08):** everything below about mux.js, the
> transmux worker and fragmented MP4 is out of date. Conversion now runs
> ffmpeg.wasm with `urls.fsx`'s exact ffmpeg call; see "Extension design
> decisions" in `CLAUDE.md`. The rest of the plan still applies.

Status: approved; decisions recorded in section 10. M0-M8 implemented
and checked automatically (2026-12-07); M9 (real content) and the manual
Chrome checks are still open.

Marks used below:

- **(verified)**: checked against current docs, npm, or the package source on
  2026-12-07.
- **(to verify)**: plausible but not confirmed; each one has a milestone step
  that proves or disproves it before anything depends on it.

## 1. Goal and non-goals

### Goal

A Manifest V3 Chrome extension that, on the user's own site:

1. Notices `.m3u8` playlists the page requests and lists them per tab in the
   popup.
2. Lets the user pick one (and a variant, if it is a master playlist), set a
   file name, and start.
3. Fetches every segment in parallel with per-segment retry, decrypts AES-128
   if needed, transmuxes MPEG-TS to MP4 with mux.js in a Web Worker as segments
   arrive in order, and saves one `.mp4` through `chrome.downloads`.
4. Keeps the `urls.fsx` rule: **all segments or no output**.

Result must match `urls.fsx` in substance: stream copy (no re-encode), first
video and first audio track, a playable `.mp4`. Fragmented MP4 is acceptable
(CLAUDE.md).

### Non-goals (v1)

| Not doing                                                              | Why / what happens instead                                                                                                 |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Re-encoding of any kind                                                | Same as `urls.fsx`.                                                                                                        |
| HEVC, AC-3, or anything but H.264 + AAC                                | mux.js does not cover it. Fail with a clear message if the transmuxer reports no video or no audio track.                  |
| Live streams (no `#EXT-X-ENDLIST`)                                     | Refuse with "live streams are not supported". Not trivial: needs playlist polling and an end condition.                    |
| `SAMPLE-AES`, `SAMPLE-AES-CTR`, DRM                                    | Refuse with a clear message. Only `METHOD=AES-128` and `METHOD=NONE`.                                                      |
| fMP4/CMAF segments (`#EXT-X-MAP`), `#EXT-X-BYTERANGE`                  | Refuse. Target streams are plain MPEG-TS. Byte ranges are easy to add later if needed.                                     |
| `#EXT-X-DISCONTINUITY`                                                 | Refuse in v1. FFmpeg-made VOD streams do not have them; supporting them needs timeline handling in mux.js (`endTimeline`). |
| Separate audio renditions (`#EXT-X-MEDIA TYPE=AUDIO` with a `URI`)     | Refuse when the chosen variant has no muxed audio. Would need two pipelines and a merge.                                   |
| Resume after browser restart, several jobs at once, Firefox, Web Store | Personal tool. One job at a time (see decision D6).                                                                        |
| Content script / DOM scanning                                          | See section 3.2.                                                                                                           |

## 2. Key facts this plan relies on

| Claim                                                                                                                                                                                                                                                                                                                                    | Status                                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Offscreen documents: reasons include `WORKERS` and `BLOBS` (`URL.createObjectURL`); only the `runtime` API is available inside; one offscreen document per extension at a time; only `AUDIO_PLAYBACK` documents close automatically, others live until `closeDocument()`.                                                                | verified (developer.chrome.com offscreen reference)                         |
| `runtime.getContexts()` (used to check whether the offscreen document exists) needs Chrome 116.                                                                                                                                                                                                                                          | verified                                                                    |
| mux.js latest is **6.3.0** (`next` tag is 7.1.1). `mp4.Transmuxer` has `push(Uint8Array)`, `flush()`, `reset()`, `endTimeline()`, `setBaseMediaDecodeTime()`; events `data` (`{ initSegment, data, ... }`), `done`, `trackinfo`, `log`. Options `remux` (default true), `keepOriginalTimestamps` (default false), `baseMediaDecodeTime`. | verified (README + `lib/mp4/transmuxer.js` in the 6.3.0 tarball)            |
| mux.js output is one init segment (`ftyp`+`moov`) followed by `moof`+`mdat` fragments. Writing the first `initSegment` once, then every `data`, gives a valid fragmented MP4 file.                                                                                                                                                       | README documents this for MSE; as a file **(to verify)** in M3              |
| mux.js ships CommonJS only (its `es/` folder still uses `require`). `require('mux.js/lib/mp4/transmuxer.js')` exports `{ Transmuxer, ... }`. No types.                                                                                                                                                                                   | verified; Vite bundling it into a worker **(to verify)** in M1              |
| WXT: unlisted pages are `entrypoints/<name>.html` or `entrypoints/<name>/index.html`, emitted as `/<name>.html`; Vitest support through `WxtVitest` from `wxt/testing/vitest-plugin` and `fakeBrowser` from `wxt/testing/fake-browser`. Latest WXT is 0.21.5, peer `typescript >=5.4`.                                                   | verified                                                                    |
| typescript-eslint 8.75.0 peer range is `typescript >=4.8.4 <6.1.0`; TypeScript 6.0.3 is the newest 6.0.x.                                                                                                                                                                                                                                | verified                                                                    |
| A blob URL created in the offscreen document can be passed to `chrome.downloads.download` in the service worker (same extension origin).                                                                                                                                                                                                 | **to verify** in M1. Commonly suggested, no official confirmation found.    |
| Extension pages with host permissions can `fetch` cross-origin without CORS and send the site's cookies with `credentials: "include"`, including SameSite=Lax/Strict cookies (Chrome treats extension requests as first party).                                                                                                          | **to verify** in M1/M6. Chromium has tests for this; exact rules not found. |
| `new Worker(new URL("./x.ts", import.meta.url), { type: "module" })` is bundled by Vite inside WXT.                                                                                                                                                                                                                                      | **to verify** in M1                                                         |
| `runtime.onMessage` listeners may return a Promise as the response in current Chrome.                                                                                                                                                                                                                                                    | **to verify**; fall back to `sendResponse` + `return true` behind a helper  |
| HLS AES-128: AES-128-CBC, PKCS7 padding, key from the `URI`, IV from the `IV` attribute or, if absent, the segment's media sequence number as a 128-bit big-endian integer (RFC 8216 5.2). WebCrypto `AES-CBC` strips PKCS7 padding itself.                                                                                              | verified from the RFC and WebCrypto spec                                    |

## 3. Architecture

### 3.1 Components and ownership

```
 page (user's site)                                   extension
 ------------------          ------------------------------------------------------------
 player fetches  ------->    SERVICE WORKER (background.ts)
 index.m3u8                    - webRequest observer: records playlists per tab
                               - owns chrome.storage.session state (detected, job status)
                               - inspects a playlist on request (fetch + parse)
                               - creates/closes the offscreen document
                               - calls chrome.downloads with the final blob URL
                               - relays nothing heavy: no segment bytes pass through it
                                  ^            |
                       popup msgs |            | offscreen msgs
                                  |            v
 POPUP (popup/)                 OFFSCREEN DOCUMENT (offscreen/)  reasons: WORKERS, BLOBS
  - lists playlists of the tab    - JobController: fetch pool, retry, AES decrypt,
  - variant picker, file name       reorder buffer, all-or-nothing rule, cancel
  - start / cancel / progress     - collects MP4 parts, builds Blob, createObjectURL
  - stateless: rebuilt from         - hosts the Worker
    storage.session on open                 |  postMessage (transferable ArrayBuffers)
                                            v
                                 TRANSMUX WORKER (transmux.worker.ts)
                                  - mux.js Transmuxer, fed segment by segment in order
                                  - emits init segment once, then one fragment per segment
```

Why each piece lives where it does:

- **Service worker**: the only always-available event handler. It is where
  `webRequest` and `downloads` events arrive, and it can call every API. It is
  also killed after ~30 s idle, cannot create Workers, and has no
  `URL.createObjectURL`, so it must not own the job. It keeps nothing in
  memory that matters: all state goes to `chrome.storage.session`, which
  survives SW restarts but not browser restarts.
- **Offscreen document**: a hidden extension page that lives until closed,
  can spawn Workers and make blob URLs. It only has the `runtime` API, so it
  cannot touch storage, downloads, or tabs; it reports to the SW by message.
  The whole job runs here so that closing the popup or the SW going idle does
  not affect it. Fetching runs here too (not in the SW) so segment bytes never
  cross a `runtime` message boundary (those are JSON-serialized and would be
  slow and size-limited).
- **Worker**: mux.js is synchronous CPU work. Keeping it off the offscreen
  document's thread keeps fetch scheduling and progress messages responsive.
  Decrypt stays in the offscreen document because WebCrypto is already async
  and off-thread.
- **Popup**: pure view. It is destroyed whenever it loses focus, so it holds
  no job state. On open it reads `storage.session` and subscribes to updates.
- **No content script** (see 3.2).

Lifecycle of the offscreen document: created on "start" if absent (checked
with `runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })`), closed
by the SW after the download reaches `complete` or `interrupted`, or after a
failed/cancelled job. It must stay open until the download has finished,
because closing it revokes its blob URLs.

### 3.2 Detection: webRequest only, plus a paste field

Decision: observe network requests in the SW with
`chrome.webRequest.onHeadersReceived` (non-blocking, `["responseHeaders"]`),
filtered to types `xmlhttprequest`, `media`, `other` (URL filter
`<all_urls>`, which only matches hosts we have permission for; per D3 that is
every host for now). A response counts as a playlist if it has status 200 and either the
URL path ends in `.m3u8` or `Content-Type` is `application/vnd.apple.mpegurl`
or `application/x-mpegurl` (case-insensitive).

Why not scan the DOM: players (hls.js, video.js) fetch playlists by XHR/fetch
and attach a MediaSource `blob:` URL to `<video>`, so the DOM usually never
contains the `.m3u8`. A native `<video src="x.m3u8">` still causes a network
request, which webRequest sees. DOM scanning would add a content script, a
third message channel, and broader permissions for little gain.

Gaps and the fallback:

- Requests made by a page's own service worker have `tabId: -1` and are not
  attributed to a tab. Keep them out of the list in v1.
- Playlists loaded before the extension was installed or the SW woke up are
  missed until the page reloads (popup shows "reload the page to detect").
- Fallback: a **"Paste playlist URL"** field in the popup. It also makes
  development testing easy.

Stored per tab in `storage.session` as `DetectedPlaylist { url, firstSeen }`,
de-duplicated by full URL (query strings kept: they often carry tokens).
Cleared on `tabs.onRemoved` and on top-frame navigation
(`webRequest` `main_frame` request for that tab, or `tabs.onUpdated` with a
new `url`, which needs no extra permission for hosts we have access to).

Permission: `webRequest` is required for observation (non-blocking use is
allowed in MV3), together with host permissions for the observed hosts.

### 3.3 Master playlists

When the user selects a playlist, the popup asks the SW to **inspect** it. The
SW fetches and parses it (the parser is pure and runs anywhere):

- Media playlist: show segment count, total duration, encrypted yes/no, and
  any blocking problem (live, SAMPLE-AES, discontinuity, ...).
- Master playlist: show a variant dropdown (resolution, bandwidth, codecs),
  **default = highest `BANDWIDTH`**, user can change it. Variants whose
  `CODECS` show a non-H.264 video codec (for example `hvc1`, `hev1`) are shown
  disabled. The chosen variant's URL (resolved against the master URL) is
  inspected as a media playlist before Start is enabled.

The detected list often contains both the master and the variant the player
picked; both are shown, labelled "master" or "media" after inspection.

### 3.4 Job pipeline (offscreen document)

```
 media playlist ──► segments[0..n-1] (absolute URLs, key info, seq numbers)
        │
        ▼
 FetchPool (concurrency C=6, window W=2C)         per segment, up to 3 attempts
   fetch ──► AES-128 decrypt (if keyed) ──► sanity check (0x47 sync, 188 multiple)
        │ failures after last attempt ──► job fails, nothing is written
        ▼
 ReorderBuffer: releases 0,1,2,... strictly in order
        │ transfer ArrayBuffer
        ▼
 Worker: transmuxer.push(bytes); transmuxer.flush()  ──► init (once) + fragment
        │ transfer ArrayBuffer
        ▼
 parts: BlobPart[]  ──► on last segment: new Blob(parts, { type: "video/mp4" })
        ──► URL.createObjectURL ──► SW ──► chrome.downloads.download
```

Rules:

- **All or nothing.** If any segment fails all attempts, cancel everything in
  flight, terminate the worker, drop all parts, report the failed indices and
  errors (like `urls.fsx` prints them), and produce no file. The incremental
  transmux is thrown away; that is the price of streaming.
- **Retry differs from `urls.fsx` on purpose.** `urls.fsx` retries all
  failures once after the first pass. The streaming pipeline needs per-segment
  retry (CLAUDE.md), so each segment gets up to 3 attempts with backoff
  (0.5 s, then 2 s) before the job fails. Retry on network errors, timeouts
  (30 s per attempt), HTTP 408/429/5xx, and a failed sanity check. Do not
  retry 401/403/404/410: they will not heal and the user should know fast.
- **Bounded memory.** The pool never starts segment `i` while
  `i >= nextToRelease + W`. A slow segment 1 can then hold back at most W
  segments (about 2 MB here), not the whole video.
- **One flush per segment.** Each released segment is `push`ed and `flush`ed,
  which is how video.js VHS drives mux.js and gives one fragment per segment.
  Flushing once at the end would make mux.js buffer the whole video.
- **Final checks** (the `urls.fsx` step 5 equivalent): the worker must have
  received exactly n segments, `trackinfo` must report both video and audio,
  and the init segment must exist; otherwise fail.
- **Output size.** At ~563 kb/s an hour is about 250 MB. A `Blob` built from
  parts is fine at that size (Chrome may back large blobs with disk). Parts
  are kept as `Uint8Array` until the end, not concatenated.

### 3.5 Message channels (one discriminated union per channel)

`runtime.sendMessage` reaches every extension context except the sender, so
SW, popup and offscreen messages each carry a `target` and receivers ignore
the rest. All incoming messages are `unknown` and pass a type guard first.

```ts
// shared
type JobId = string; // crypto.randomUUID()

type JobSpec = {
  jobId: JobId;
  mediaPlaylistUrl: string;
  filename: string; // already sanitized, ends in .mp4
  concurrency: number;
  maxAttempts: number;
};

type SegmentFailure = { index: number; url: string; error: string };

type JobStatus =
  | { phase: "starting"; jobId: JobId; filename: string }
  | {
      phase: "fetching";
      jobId: JobId;
      filename: string;
      done: number;
      total: number;
      bytes: number;
    }
  | { phase: "saving"; jobId: JobId; filename: string }
  | { phase: "done"; jobId: JobId; filename: string; downloadId: number }
  | {
      phase: "failed";
      jobId: JobId;
      filename: string;
      reason: string;
      failures: SegmentFailure[];
    }
  | { phase: "cancelled"; jobId: JobId; filename: string };

// channel 1: popup -> SW (request/response)
type PopupRequest =
  | { target: "sw"; type: "getTabState"; tabId: number }
  | { target: "sw"; type: "inspect"; url: string }
  | { target: "sw"; type: "start"; spec: Omit<JobSpec, "jobId"> }
  | { target: "sw"; type: "cancel"; jobId: JobId };

type PopupResponse<R extends PopupRequest> = R extends { type: "getTabState" }
  ? { detected: DetectedPlaylist[]; job: JobStatus | null; settings: Settings }
  : R extends { type: "inspect" }
    ? InspectResult
    : R extends { type: "start" }
      ? { ok: true; jobId: JobId } | { ok: false; reason: string }
      : { ok: boolean };

type InspectResult =
  | {
      kind: "media";
      url: string;
      segments: number;
      durationSec: number;
      encrypted: boolean;
      problems: string[];
    }
  | {
      kind: "master";
      url: string;
      variants: VariantInfo[];
      defaultIndex: number;
    }
  | { kind: "error"; url: string; reason: string };

// channel 2: SW -> popup (push updates; popup may be closed, so errors ignored)
type PopupEvent =
  | {
      target: "popup";
      type: "detected";
      tabId: number;
      detected: DetectedPlaylist[];
    }
  | { target: "popup"; type: "job"; status: JobStatus };

// channel 3: SW -> offscreen
type OffscreenCommand =
  | { target: "offscreen"; type: "startJob"; spec: JobSpec }
  | { target: "offscreen"; type: "cancelJob"; jobId: JobId }
  | { target: "offscreen"; type: "releaseOutput"; jobId: JobId }; // revoke blob URL

// channel 4: offscreen -> SW
type OffscreenEvent =
  | {
      target: "sw";
      type: "progress";
      jobId: JobId;
      done: number;
      total: number;
      bytes: number;
    }
  | {
      target: "sw";
      type: "output";
      jobId: JobId;
      blobUrl: string;
      filename: string;
    }
  | {
      target: "sw";
      type: "failed";
      jobId: JobId;
      reason: string;
      failures: SegmentFailure[];
    }
  | { target: "sw"; type: "cancelled"; jobId: JobId };

// channel 5: offscreen <-> worker (postMessage, ArrayBuffers transferred)
type ToWorker =
  | { type: "segment"; index: number; bytes: ArrayBuffer }
  | { type: "end"; expected: number };

type FromWorker =
  | { type: "trackInfo"; hasVideo: boolean; hasAudio: boolean }
  | { type: "init"; bytes: ArrayBuffer }
  | { type: "fragment"; index: number; bytes: ArrayBuffer }
  | { type: "finished"; segments: number }
  | { type: "error"; message: string };
```

Progress events are throttled to about 4 per second. The SW writes each
status to `storage.session` (key `job`) and rebroadcasts it as `PopupEvent`.

Guards are hand-written per union (a `type` switch plus field checks), with
small helpers like `isRecord(x: unknown): x is Record<string, unknown>`. No
schema library: the surface is small. See D9.

### 3.6 Start, cancel, finish, popup closing

- **Start**: popup sends `start`. SW refuses if a job is active (D6), writes
  `{ phase: "starting" }`, ensures the offscreen document exists, sends
  `startJob`.
- **Cancel**: popup sends `cancel`, SW forwards `cancelJob`. The offscreen
  `JobController` aborts a shared `AbortController` (every fetch takes its
  signal), terminates the worker, drops parts, replies `cancelled`. SW closes
  the offscreen document.
- **Finish**: offscreen sends `output` with a blob URL. SW calls
  `downloads.download({ url, filename, conflictAction: "uniquify", saveAs: false })`,
  stores `{ downloadId -> jobId }` in `storage.session` (the SW may sleep
  before the download ends), and on `downloads.onChanged` reaching `complete`
  or `interrupted` sends `releaseOutput` and closes the offscreen document.
- **Popup closes mid-job**: nothing happens to the job. On reopen the popup
  reads `job` from `storage.session` and continues showing progress.
- **Tab closes or navigates mid-job**: job continues; it does not depend on
  the tab. The tab's detected list is cleared.
- **Browser closes mid-job**: job is lost; on next start `storage.session` is
  empty anyway.
- **Badge**: show `xx%` on the action badge during a job so progress is visible
  without the popup. Cheap; last milestone.

### 3.7 Permissions and network

```jsonc
// produced from wxt.config.ts
"minimum_chrome_version": "116",
"permissions": ["webRequest", "offscreen", "downloads", "storage"],
"host_permissions": ["<all_urls>"] // D3: narrow to site, CDN and key hosts later
```

- `webRequest`: detection. Not `webRequestBlocking` (not available to normal
  MV3 extensions and not needed).
- `offscreen`, `downloads`, `storage`: as described above.
- No `tabs`: tab IDs come from `tabs.query({ active: true, currentWindow: true })`
  and we only need the URL/title of tabs on hosts we already have permission for.
- No `cookies`: fetches use `credentials: "include"` and the browser attaches
  the site's cookies (to verify, see section 2).
- Host permissions must cover the page host (webRequest attribution), the
  playlist host, the segment host and the key host. Per D3 this is
  `<all_urls>` for now, because the CDN domains are not known yet. The cost:
  the extension can fetch from any site and the webRequest listener runs for
  every request in every tab. The listener only keeps responses that look
  like playlists, and only in `storage.session`. Narrow the list in
  `wxt.config.ts` once the hosts are known.
- **Referer/Origin**: extension fetches send `Origin: chrome-extension://<id>`
  and no page Referer. If the CDN checks either, add a `declarativeNetRequest`
  session rule that sets `Referer` for requests initiated by the extension.
  Only if M6 shows it is needed; it adds a permission.

### 3.8 Output file name

Default: the **parent folder name of the media playlist URL path**, which is
what `urls.fsx` does with the segments' folder (`.../content-1/index.m3u8` ->
`content-1.mp4`). If that is empty or generic (`hls`, `video`, a bare number
or hash), fall back to the tab title. The popup shows it in an editable field.
Sanitize: strip `\/:*?"<>|` and control characters, collapse whitespace, cap
at 120 characters, force `.mp4`. Saved into the default Downloads folder,
`uniquify` on conflict. See D5.

## 4. File and folder layout

WXT with `srcDir: "src"` keeps extension code apart from the F# scripts at the
root.

```
m3u8dl/
  package.json                (existing, extended)
  .prettierrc.json            (existing)
  .prettierignore             (existing; already ignores segment_*.ts, .output, .wxt)
  wxt.config.ts               manifest fields, srcDir, permissions
  tsconfig.json               extends .wxt/tsconfig.json + strict flags
  eslint.config.mjs
  vitest.config.ts
  scripts/
    make-fixtures.sh          ffmpeg: builds test HLS streams (plain, AES-128, master)
    serve-fixtures.sh         python3 -m http.server on test/fixtures (manual e2e)
    compare.sh                ffprobe/framemd5 comparison of two .mp4 files
  src/
    entrypoints/
      background.ts           SW: detection, state, routing, offscreen lifecycle, downloads
      popup/index.html
      popup/main.ts           view rendering + popup message calls
      popup/style.css
      offscreen/index.html
      offscreen/main.ts       message handling, owns one JobController
    workers/
      transmux.worker.ts      mux.js wrapper; speaks ToWorker/FromWorker
    lib/
      hls/parse.ts            parsePlaylist(text, baseUrl) -> Playlist
      hls/types.ts            MasterPlaylist, MediaPlaylist, Segment, KeyInfo, Variant
      hls/variant.ts          pickDefaultVariant, isSupportedVariant
      hls/check.ts            unsupportedFeatures(media) -> string[]
      net/pool.ts             runPool(): bounded, windowed, ordered-release scheduler
      net/retry.ts            fetchWithRetry(), isRetryable()
      crypto/aes128.ts        KeyCache, ivFor(segment), decryptSegment()
      pipeline/reorder.ts     ReorderBuffer<T>
      pipeline/job.ts         JobController (wires pool, decrypt, reorder, worker, parts)
      pipeline/mpegts.ts      looksLikeMpegTs(bytes)
      detect.ts               isPlaylistResponse(details)
      filename.ts             defaultFilename(), sanitizeFilename()
      guards.ts               isRecord, isString, isNumber, ...
    messages/
      popup.ts                PopupRequest, PopupResponse, PopupEvent + guards + send helper
      offscreen.ts            OffscreenCommand, OffscreenEvent + guards
      worker.ts               ToWorker, FromWorker + guards
      job.ts                  JobSpec, JobStatus, SegmentFailure
    types/
      mux.js.d.ts             declare module "mux.js/lib/mp4/transmuxer.js"
  test/
    fixtures/                 generated by make-fixtures.sh (segment_*.ts, *.m3u8, key)
  (unit tests sit next to the code: src/lib/**/*.test.ts)
```

Fixture segments are named `segment_%d.ts` on purpose so the existing
Prettier, ESLint and tsconfig exclusions cover them.

## 5. Module breakdown

### `lib/hls/parse.ts`

```ts
type KeyInfo =
  | { method: "NONE" }
  | { method: "AES-128"; uri: string; iv: Uint8Array | null }
  | { method: "UNSUPPORTED"; raw: string }; // SAMPLE-AES etc.

type Segment = {
  index: number; // 0-based position, used for ordering
  sequence: number; // EXT-X-MEDIA-SEQUENCE + index, used for the default IV
  url: string; // absolute, resolved with new URL(uri, playlistUrl)
  durationSec: number;
  key: KeyInfo;
  discontinuityBefore: boolean;
};

type MediaPlaylist = {
  kind: "media";
  url: string;
  segments: Segment[];
  endList: boolean;
  hasMap: boolean;
  hasByteRange: boolean;
};

type Variant = {
  url: string;
  bandwidth: number;
  resolution: { width: number; height: number } | null;
  codecs: string[];
  audioGroup: string | null;
};

type MasterPlaylist = {
  kind: "master";
  url: string;
  variants: Variant[];
  audioRenditionsWithUri: string[];
};

type ParseResult =
  | { ok: true; playlist: MediaPlaylist | MasterPlaylist }
  | { ok: false; error: string };

function parsePlaylist(text: string, playlistUrl: string): ParseResult;
function parseAttributeList(s: string): Map<string, string>; // handles quoted commas
```

Behavior: require `#EXTM3U` first line; handle CRLF and BOM; master if any
`#EXT-X-STREAM-INF`; key state carries forward until the next `#EXT-X-KEY`;
key `URI` resolved against the playlist URL; `IV=0x...` parsed to 16 bytes.
Unknown tags are ignored. Pure, no I/O.

### `lib/hls/variant.ts`, `lib/hls/check.ts`

- `pickDefaultVariant(variants): number` highest supported bandwidth, ties to
  larger resolution.
- `isSupportedVariant(v)` false when `codecs` names `hvc1`/`hev1`/`av01`/`vp09`
  or `ac-3`/`ec-3`; empty `codecs` counts as supported (unknown).
- `unsupportedFeatures(media): string[]` live (no ENDLIST), MAP, BYTERANGE,
  discontinuity, unsupported key method, zero segments. Non-empty means Start
  stays disabled and the reasons are shown.

### `lib/net/pool.ts`

```ts
type PoolOptions<T> = {
  count: number;
  concurrency: number;
  window: number;
  signal: AbortSignal;
  task: (index: number, signal: AbortSignal) => Promise<T>; // throws on final failure
  onReady: (index: number, value: T) => Promise<void>; // called strictly in index order
};

type PoolResult =
  { ok: true } | { ok: false; failures: { index: number; error: string }[] };

function runPool<T>(opts: PoolOptions<T>): Promise<PoolResult>;
```

Uses `ReorderBuffer` inside. On the first final failure it aborts a child
controller so in-flight work stops, waits for settled promises, and returns
all failures collected so far. `onReady` awaiting lets the worker apply
backpressure. Pure apart from the injected `task`, so it is unit-testable
with fake tasks and fake timers.

### `lib/net/retry.ts`

```ts
type RetryPolicy = { maxAttempts: number; backoffMs: readonly number[]; timeoutMs: number };

class HttpError extends Error { constructor(readonly status: number, url: string) }

function isRetryable(e: unknown): boolean;
function fetchBytes(url: string, signal: AbortSignal, timeoutMs: number): Promise<Uint8Array>;
function withRetry<T>(fn: (signal: AbortSignal) => Promise<T>, policy: RetryPolicy, signal: AbortSignal): Promise<T>;
```

`fetchBytes` uses `credentials: "include"`, `cache: "no-store"`, and
`AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])`.

### `lib/crypto/aes128.ts`

```ts
class KeyCache {
  constructor(
    fetchKey: (url: string, signal: AbortSignal) => Promise<Uint8Array>,
  );
  get(uri: string, signal: AbortSignal): Promise<CryptoKey>; // one fetch per URI, shared promise
}
function ivFor(segment: Segment & { key: { method: "AES-128" } }): Uint8Array; // tag IV or sequence, 16 bytes big-endian
function decryptSegment(
  data: Uint8Array,
  key: CryptoKey,
  iv: Uint8Array,
): Promise<Uint8Array>;
```

Key must be exactly 16 bytes, else the job fails with a clear reason. Key
fetches use the same retry policy. A failed key cache entry is evicted so a
retry refetches.

### `lib/pipeline/reorder.ts`

```ts
class ReorderBuffer<T> {
  constructor(release: (index: number, value: T) => Promise<void>);
  put(index: number, value: T): Promise<void>; // releases 0..k as soon as contiguous
  get nextIndex(): number;
  get buffered(): number;
}
```

Releases are serialized (no overlapping `release` calls). Rejects a duplicate
index or one below `nextIndex`.

### `lib/pipeline/mpegts.ts`

`looksLikeMpegTs(b)`: length > 0, multiple of 188, `b[0] === 0x47` and
`b[188] === 0x47` when present. Same idea as `find_missing.py -s`. A failed
check after decrypt is treated as a retryable error (most likely a truncated
download or wrong key).

### `workers/transmux.worker.ts` and `types/mux.js.d.ts`

```ts
// types/mux.js.d.ts: only what is used
declare module "mux.js/lib/mp4/transmuxer.js" {
  export type TransmuxedSegment = { initSegment: Uint8Array; data: Uint8Array };
  export type TrackInfo = { hasVideo: boolean; hasAudio: boolean };
  export type TransmuxerOptions = {
    remux?: boolean;
    keepOriginalTimestamps?: boolean;
    baseMediaDecodeTime?: number;
  };
  export class Transmuxer {
    constructor(options?: TransmuxerOptions);
    on(event: "data", cb: (segment: TransmuxedSegment) => void): void;
    on(event: "trackinfo", cb: (info: TrackInfo) => void): void;
    on(event: "done", cb: () => void): void;
    push(bytes: Uint8Array): void;
    flush(): void;
    reset(): void;
  }
}
```

Exact field names of `trackinfo` and of the data event get checked against
the 6.3.0 source when the file is written; the `.d.ts` must match the source,
not this sketch.

Worker logic: one `Transmuxer({ remux: true })` per job. For each `segment`
message, `push` then `flush`; on `data`, post `init` once (first time only)
and `fragment` with `data`, transferring buffers. Count segments; on `end`,
check the count equals `expected` and that `trackinfo` saw both tracks, then
post `finished`, else `error`. A segment that yields no `data` is an error
(the job must not silently lose a segment).

### `lib/pipeline/job.ts`

```ts
type JobCallbacks = {
  progress: (p: { done: number; total: number; bytes: number }) => void;
};

type JobOutcome =
  | { kind: "output"; blob: Blob }
  | { kind: "failed"; reason: string; failures: SegmentFailure[] }
  | { kind: "cancelled" };

class JobController {
  constructor(
    spec: JobSpec,
    deps: { fetchBytes: typeof fetchBytes; createWorker: () => Worker },
  );
  run(cb: JobCallbacks): Promise<JobOutcome>;
  cancel(): void;
}
```

Steps: fetch and parse the media playlist, re-run `unsupportedFeatures`
(the playlist may have changed since inspect), run the pool with
fetch, decrypt and check as the task and "post to worker" as `onReady`, then
send `end`, await `finished`, build the Blob. Any error path terminates the
worker and drops parts. Dependencies are injected so a test can run it with a
fake fetch.

### `entrypoints/background.ts`

- `webRequest.onHeadersReceived` -> `detect.isPlaylistResponse` -> update
  `storage.session["tab:<id>"]` -> `PopupEvent.detected`.
- `tabs.onRemoved`, `tabs.onUpdated` -> clear tab entry.
- `runtime.onMessage` -> guard -> switch on `PopupRequest` / `OffscreenEvent`.
- `ensureOffscreen()` / `closeOffscreen()` with a module-level promise to
  avoid racing two `createDocument` calls.
- `downloads.onChanged` -> finish handling.
- All listeners registered synchronously at top level (MV3 requirement for
  waking the SW).

### `entrypoints/popup/main.ts`

Vanilla TypeScript and DOM, no UI framework (D8). Views: list of detected
playlists (plus paste field), playlist detail (inspect result, variant
dropdown, file name, concurrency), active job (progress bar, `x/y segments`,
MB, Cancel), result (done / failed with failure list / cancelled). Settings
(concurrency 1 to 16, default 6) persisted in `storage.local`.

## 6. Tooling setup (consistent with CLAUDE.md)

1. Scaffold WXT into the existing folder without overwriting `package.json`,
   Prettier files, or `.claude/` (run `npx wxt@0.21 init` in a temp folder and
   copy the pieces in, or add `wxt` manually and create the entrypoints).
   Do this only after D1 is approved.
2. Dependencies (exact versions pinned in `package.json`, checked again at
   install time):
   - runtime: `mux.js@6.3.0`
   - dev: `wxt@0.21.x`, `typescript@~6.0.3`, `eslint@10`, `@eslint/js`,
     `typescript-eslint@8`, `eslint-config-prettier@10`, `vitest` (version
     compatible with WXT's Vite), `prettier` (existing).
3. `package.json` scripts:
   ```json
   "postinstall": "wxt prepare",
   "dev": "wxt",
   "build": "wxt build",
   "zip": "wxt zip",
   "typecheck": "tsc --noEmit",
   "lint": "eslint .",
   "test": "vitest run",
   "test:watch": "vitest",
   "check": "npm run format:check && npm run typecheck && npm run lint && npm run test",
   "fixtures": "scripts/make-fixtures.sh"
   ```
4. `tsconfig.json`:
   ```jsonc
   {
     "extends": "./.wxt/tsconfig.json",
     "compilerOptions": {
       "strict": true,
       "noUncheckedIndexedAccess": true,
       "exactOptionalPropertyTypes": true,
       "noImplicitOverride": true,
       "noImplicitReturns": true,
       "noFallthroughCasesInSwitch": true,
     },
     "exclude": ["**/segment_*.ts", "test/fixtures", ".output", "node_modules"],
   }
   ```
   `exclude` replaces the parent's list rather than merging, so copy whatever
   `.wxt/tsconfig.json` excludes into it (to check after `wxt prepare`).
   The worker file needs `WebWorker` lib types; give it a triple-slash
   `/// <reference lib="webworker" />` or a small nested tsconfig (decide
   when it fails to type-check; no `any` either way).
5. `eslint.config.mjs` (flat config, `defineConfig` from `eslint/config`):
   ```js
   export default defineConfig(
     {
       ignores: [
         ".output/",
         ".wxt/",
         "node_modules/",
         "**/segment_*.ts",
         "test/fixtures/",
       ],
     },
     js.configs.recommended,
     tseslint.configs.strictTypeChecked,
     tseslint.configs.stylisticTypeChecked,
     {
       languageOptions: {
         parserOptions: {
           projectService: true,
           tsconfigRootDir: import.meta.dirname,
         },
       },
       linterOptions: { reportUnusedDisableDirectives: "error" },
       rules: { "@typescript-eslint/no-unsafe-type-assertion": "error" },
     },
     {
       files: ["**/*.mjs", "**/*.js"],
       extends: [tseslint.configs.disableTypeChecked],
     },
     prettierConfig, // eslint-config-prettier, last
   );
   ```
6. `vitest.config.ts` with `WxtVitest()`; `environment: "node"` (Node has
   `crypto.subtle`, `fetch`, `Blob`). Tests needing `browser.*` use
   `fakeBrowser`.
7. Load unpacked: `npm run build`, then `chrome://extensions` -> Developer
   mode -> Load unpacked -> `.output/chrome-mv3`. `npm run dev` opens a Chrome
   with the extension and hot reload.
8. The existing Claude hook starts running ESLint on TS files as soon as
   `eslint.config.mjs` exists; nothing to change there.

## 7. Testing

### Unit tests: Vitest

Why Vitest: WXT supports it first-class (`WxtVitest`, `fakeBrowser`), it
reuses the Vite config and TS setup so there is no second transform
pipeline, and it handles ESM and fake timers well. Jest would need extra
TS/ESM setup for no gain.

| Module          | Cases                                                                                                                                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `parse`         | media vs master; relative, root-relative and absolute URIs; query strings kept; CRLF/BOM; key carry-forward and reset by `METHOD=NONE`; `IV` parsing; media sequence; quoted commas in attributes; ENDLIST missing |
| `variant/check` | default pick, HEVC disabled, each unsupported feature reported                                                                                                                                                     |
| `pool`          | concurrency never exceeded; window respected; `onReady` strictly ordered under random completion order; retry then success; final failure aborts others and reports all failures; external abort                   |
| `reorder`       | out-of-order puts, duplicates rejected, serialized releases                                                                                                                                                        |
| `retry`         | retryable vs non-retryable statuses, backoff with fake timers, timeout                                                                                                                                             |
| `aes128`        | IV from sequence number; decrypting an ffmpeg-encrypted fixture segment gives bytes equal to the plain fixture segment; wrong key length                                                                           |
| `mpegts`        | good, truncated, wrong sync byte                                                                                                                                                                                   |
| `filename`      | folder-name default, generic-name fallback, sanitizing                                                                                                                                                             |
| `guards`        | each message union accepts its members and rejects near misses                                                                                                                                                     |

### Integration test (Node, needs ffmpeg/ffprobe; skipped when absent)

`scripts/make-fixtures.sh` builds, with ffmpeg's `testsrc2` + `sine` sources
encoded as H.264 High and AAC-LC 44.1 kHz stereo (close to the probed
stream), 4 s segments, about 30 s total:

- `plain/index.m3u8` with relative `segment_%d.ts`
- `aes/index.m3u8` with `-hls_key_info_file` (with and without explicit IV)
- `master/index.m3u8` pointing at two variants

The test runs the worker's transmux logic in-process over `plain/` segments,
writes the `.mp4` to a temp dir and checks with `ffprobe`: one h264 video
and one aac audio stream, duration within 0.1 s of the playlist total, and
`ffmpeg -v error -i out.mp4 -f null -` prints nothing.

### Manual end to end

1. `scripts/serve-fixtures.sh` serves `test/fixtures` on `localhost:8000`,
   with a tiny `index.html` that `fetch`es the playlist (enough for
   webRequest to detect it). Dev builds add `http://localhost/*` and
   `http://127.0.0.1/*` to host permissions (D11); with `<all_urls>` (D3) a
   production build reaches them too.
2. In Chrome: open the page, popup lists the playlist, start, file lands in
   Downloads. Repeat for `aes/` and `master/`.
3. Compare against `urls.fsx` on the same stream (it needs absolute URLs, so
   generate an absolute-URL copy of the playlist with `sed`):
   `scripts/compare.sh ext.mp4 urls.mp4` reports, side by side,
   `ffprobe -show_streams -show_format` (codec, profile, size, fps, sample
   rate, channels, duration), `-count_frames` frame counts per stream, and
   `ffmpeg -i x.mp4 -map 0:v -f framemd5 -` (decoded video frame hashes).
   Pass: same codecs and parameters, same frame counts, identical decoded
   video hashes, durations within one frame. Container-level differences
   (fragmented vs faststart, edit lists) are expected.
4. Real site: one real video, then compare the same way with `urls.fsx`.
5. Failure paths: stop the server mid-job (job fails, no file, failure list
   shown); cancel mid-job; close popup mid-job and reopen; close the source
   tab mid-job.
6. Play the result in Chrome, VLC and mpv, and seek to the middle and end
   (fMP4 seeking is the main player-compatibility risk, see R3).

## 8. Milestones

Each one ends with something runnable and a check. Nothing in a later
milestone is started before the earlier check passes.

| #   | Milestone                       | Done when                                                                                                                                                                                                                                                                                                                                                                                             |
| --- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0  | Tooling and empty extension     | `npm run check` and `npm run build` pass; unpacked extension loads; popup shows a placeholder; the Claude hook lints a `.ts` edit.                                                                                                                                                                                                                                                                    |
| M1  | **MV3 spike** (de-risk)         | Popup button -> SW creates offscreen doc -> offscreen starts a module Worker that imports mux.js and echoes -> offscreen builds a small Blob, sends its blob URL -> SW downloads it -> file appears; offscreen closes after `complete`. Also one cross-origin `fetch` with cookies from the offscreen doc to the real site. Each "to verify" in section 2 is ticked or a fallback is chosen (see R1). |
| M2  | Fixtures + playlist parser      | `make-fixtures.sh` works; parser, variant and check tests pass.                                                                                                                                                                                                                                                                                                                                       |
| M3  | Transmux in Node                | Integration test turns the plain fixture into an `.mp4` that passes the ffprobe checks and plays in VLC/mpv with seeking. Confirms the init-once + fragments file layout.                                                                                                                                                                                                                             |
| M4  | Pool, retry, reorder            | Unit tests pass, including random completion order and the window bound.                                                                                                                                                                                                                                                                                                                              |
| M5  | AES-128                         | Decrypt tests pass against the ffmpeg-encrypted fixture, both IV modes.                                                                                                                                                                                                                                                                                                                               |
| M6  | Job end to end (paste URL only) | Paste fixture playlist URL in popup -> `.mp4` downloaded; plain and AES fixtures; killing the server mid-job gives no file and a failure list.                                                                                                                                                                                                                                                        |
| M7  | Detection and master playlists  | Opening the fixture page lists playlists for that tab only; list clears on navigation; master shows variants with the default preselected.                                                                                                                                                                                                                                                            |
| M8  | Job UX                          | Progress, cancel, popup close/reopen, file name field, concurrency setting, badge percentage.                                                                                                                                                                                                                                                                                                         |
| M9  | Verification on real content    | `compare.sh` passes against `urls.fsx` output for one real video; manual failure-path checks from section 7 done.                                                                                                                                                                                                                                                                                     |

## 9. Risks

| #   | Risk                                                                                                                                 | Mitigation                                                                                                                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1  | `chrome.downloads` in the SW cannot use a blob URL made in the offscreen document.                                                   | Found in M1, before any pipeline code. Fallback: run the job in a visible extension tab page (`job.html`) instead of an offscreen document. Extension tab pages have every API (Workers, blob URLs, `downloads`), at the cost of an open tab during the job. |
| R2  | Site cookies not sent, or the CDN checks Referer/Origin, so segment fetches get 403.                                                 | Found in M1 with one real request. Fix with a `declarativeNetRequest` header rule (new permission) or, for cookies, with the tab-page fallback. Ask before adding permissions.                                                                               |
| R3  | Fragmented MP4 (no `sidx`/`mfra`, `moov` duration 0) seeks badly in some players (for example Windows' default player or QuickTime). | CLAUDE.md accepts fMP4. Check in M3 with the players you actually use. If it is a problem, add a later step that rewrites the fragments into a progressive MP4 with a full `moov` (own box writer or mp4box.js). See D7.                                     |
| R4  | mux.js changes timing at segment edges (drops early audio, A/V offset) compared to ffmpeg.                                           | `compare.sh` checks frame counts and durations; a mismatch shows up in M3/M9. `keepOriginalTimestamps` is a lever to try.                                                                                                                                    |
| R5  | mux.js is CommonJS and old-style; bundling it into a module worker under Vite could fail or bloat.                                   | M1 imports it in the worker. Import `mux.js/lib/mp4/transmuxer.js` only, not the whole library.                                                                                                                                                              |
| R6  | Memory on very long videos (several GB).                                                                                             | Window bound keeps input small; output parts are Blob parts. If needed later, stream output into OPFS instead of memory. Not a v1 concern at ~250 MB/hour.                                                                                                   |
| R7  | Playlists missed (requests from a page service worker, tabId -1; playlist loaded before SW start).                                   | Paste-URL fallback; "reload page" hint.                                                                                                                                                                                                                      |
| R8  | Signed segment URLs expire during a long job.                                                                                        | Not a problem at these durations. If it shows up: refetch the playlist and retry with fresh URLs (later).                                                                                                                                                    |
| R9  | WXT 0.x makes breaking changes.                                                                                                      | Pin the exact version; WXT is a thin layer here (entrypoints, manifest, build).                                                                                                                                                                              |

## 10. Decisions

Settled by the user on 2026-12-07.

| #   | Decision                                                               | Choice                                                                                                                                                                                                                                                                                  |
| --- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Scaffold                                                               | **WXT 0.21.x**, `srcDir: "src"`.                                                                                                                                                                                                                                                        |
| D2  | Job host                                                               | **Offscreen document.** Fall back to the extension tab page (R1) only if the M1 checks show the offscreen document cannot work.                                                                                                                                                         |
| D3  | Host permissions                                                       | **`<all_urls>` for now.** The CDN is still being built and its domains are unknown. Kept in one place in `wxt.config.ts` with a comment that it must be narrowed to the site, CDN and key hosts once they are known. Consequence: webRequest sees every site's requests (see 3.2, 3.7). |
| D4  | Default concurrency and retries                                        | **6 parallel, 3 attempts per segment** (0.5 s, 2 s backoff), concurrency adjustable 1 to 16 in the popup.                                                                                                                                                                               |
| D5  | Default file name                                                      | **Playlist parent folder name**, falling back to the tab title when the folder name is generic. Always editable before start.                                                                                                                                                           |
| D6  | One job or several at once                                             | **One at a time.** A second Start is refused with "a job is running".                                                                                                                                                                                                                   |
| D7  | Fragmented vs progressive MP4                                          | **Fragmented in v1.**                                                                                                                                                                                                                                                                   |
| D8  | Popup UI framework                                                     | **Vanilla TypeScript + DOM.**                                                                                                                                                                                                                                                           |
| D9  | Runtime validation of messages                                         | **Hand-written type guards.**                                                                                                                                                                                                                                                           |
| D10 | Unsupported features (live, discontinuity, separate audio, byte range) | **Refuse with a clear reason** in v1.                                                                                                                                                                                                                                                   |
| D11 | Dev-only `localhost` host permission for fixtures                      | **Added only in `wxt dev` builds.** While D3 is `<all_urls>` this is redundant (it already matches localhost); it starts to matter once D3 is narrowed.                                                                                                                                 |
