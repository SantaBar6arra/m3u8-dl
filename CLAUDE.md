# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Personal tooling for turning HLS streams (an `.m3u8` playlist plus `.ts`
segments) from a site the user owns into a single `.mp4`. It has two parts:
the original local F# scripts, and a **Chrome extension** (WXT, MV3, code in
`src/`) that detects `.m3u8` playlists on a page and does in the browser what
`urls.fsx` does: fetch the playlist, fetch every segment, remux to `.mp4`, and
hand the result to the browser as a download. This is not a git repository.

## The extension

Design, message contracts, decisions (D1-D11) and milestones are in
`.claude-artifacts/initial-impl/PLAN.md`; read it before changing the
architecture. In short: the service worker (`src/entrypoints/background.ts`,
`src/sw/`) detects playlists with `webRequest`, keeps state in
`storage.session`, and owns the offscreen document and `chrome.downloads`.
The job runs in the offscreen document (`src/entrypoints/offscreen/`,
`src/lib/pipeline/job.ts`): windowed parallel fetch with retry, AES-128 via
WebCrypto, each segment written to an OPFS work folder as `segment_<n>.ts`,
then the `urls.fsx` ffmpeg call on a rewritten playlist copy, reading the
segments from disk and writing the MP4 to an OPFS file that is downloaded
from there (`src/lib/pipeline/remux.ts`, `src/lib/pipeline/opfs.ts`,
`src/entrypoints/offscreen/ffmpeg.ts`, `src/workers/ffmpeg.worker.ts`). The popup (`src/entrypoints/popup/`) is a
stateless view written in Preact + `@preact/signals` (JSX compiled by Vite
from tsconfig's `jsx`/`jsxImportSource`, no Preact Vite plugin). Like the SW
(`background.ts` + `src/sw/`), its entrypoint `main.tsx` only mounts and
starts; the code is in `src/popup/`: `state.ts` (signals), `actions.ts` (all
SW calls and state changes; components only call these), `api.ts`, pure
`format.ts` (unit-tested), `components/` (one view per file, `App.tsx` is
the root; the sticky `Header` holds the paste field; each detected row has
a view button, which opens the playlist text read-only in `SourceView` via
the SW's `source` request, and a download button) and `styles/` (`theme.css` holds the color variables,
then `controls.css`, `views.css`). The theme is black/dark yellow (`--accent` variables) and dark only (no
light theme is planned). Keep the element ids and button labels the e2e tests
select by. Message unions and guards are in `src/messages/`.
Host permissions are `<all_urls>` for now (D3), set in one place in
`wxt.config.ts`. The extension icons are `public/icon/{16,32,48,128}.png`
(same colors as the theme); WXT adds them to the manifest by itself.

```sh
npm install                 # also runs `wxt prepare` (generates .wxt/)
npm run build               # production build -> .output/chrome-mv3
npm run dev                 # dev build with reload; opens a Chrome
npm run typecheck           # tsc --noEmit
npm run lint                # eslint .
npm test                    # vitest: unit + Node integration (needs ffmpeg)
npx vitest run src/lib/hls/parse.test.ts   # one test file
npx vitest run -t "retries transient"      # tests by name
npm run test:e2e            # build, then Playwright Chromium + extension
npm run check               # format:check + typecheck + lint + test
npm run fixtures            # regenerate test/fixtures (ffmpeg, openssl)
scripts/serve-fixtures.sh   # serve fixtures on http://127.0.0.1:8000
scripts/compare.sh a.mp4 b.mp4   # ffprobe + decoded-frame comparison
```

Load unpacked: `npm run build`, then `chrome://extensions` -> Developer mode
-> Load unpacked -> `.output/chrome-mv3`. After a rebuild, press the reload
icon on the extension's card.

Test layout: unit tests next to the code (`src/**/*.test.ts`); Node
integration tests and helpers in `test/`; Playwright e2e in `test/e2e/`
(separate `vitest.e2e.config.ts`; needs `npx playwright install chromium`, and
uses the system Google Chrome for the H.264 playback check). Fixtures are
generated into `test/fixtures/` (gitignored, prettierignored, excluded from
tsconfig/ESLint); tests generate them on first run.

## The reference script

`urls.fsx` is the reference for the extension's behavior. Run it with the
.NET SDK (`dotnet fsi`) and `ffmpeg` on PATH:

```sh
./urls.fsx -p path/to/index.m3u8 [-o mp4dir] [-t threads] [--keep]
```

F# formatting follows `.editorconfig` (4 spaces, 80 columns, Stroustrup
bracket style, as Fantomas applies it).

## How `urls.fsx` works (the behavior to port)

1. Copies the playlist to `<name>-local.m3u8` beside it; the original is never
   modified.
2. Every line that parses as an absolute http(s) URL is a segment. Segments are
   numbered by their 1-based position among URL lines and saved as
   `segment_<i>.ts` next to the playlist.
3. Downloads run in parallel (default 4) with a single `x/y downloaded`
   progress line. Failures are collected, not thrown, then retried **once**.
4. If anything is still missing after the retry, it stops without converting:
   a partial video is treated as worthless.
5. Rewrites the URL lines in the copy to local file names, then verifies every
   non-comment line points at an existing file, because ffmpeg aborts on a
   dead reference.
6. Remuxes with ffmpeg, stream copy only (no re-encode):
   `-protocol_whitelist file,crypto,data -map 0:v:0 -map 0:a:0 -c copy
-bsf:a aac_adtstoasc -movflags +faststart`. The output is named after the
   segments' folder.
7. Deletes the segments and the playlist copy unless `--keep`.

## Extension design decisions

- **Convert with ffmpeg.wasm and `urls.fsx`'s exact ffmpeg call**
  (`FFMPEG_ARGS` in `src/lib/pipeline/remux.ts`, unit-tested against the
  script). No custom muxing code: the user's requirement is that the
  conversion be ffmpeg's, with only the script's flow (download, retry,
  rewrite playlist, run ffmpeg) around it. This is settled: do not add a
  JS transmuxer or any other converter.
- ffmpeg.wasm uses the single-threaded `@ffmpeg/core` (no SharedArrayBuffer,
  so no cross-origin isolation). It needs `'wasm-unsafe-eval'` in the
  manifest's `extension_pages` CSP (`wxt.config.ts`); without it the core
  fails to compile and every job fails. The core wasm is ~32 MB of the build.
- **Our own ffmpeg worker** (`src/workers/ffmpeg.worker.ts`) loads the core
  itself. Chrome rejects a `postMessage` of an ArrayBuffer of about 2 GiB or
  more ("size exceeds the supported range"), and large in-memory Blobs fail
  to read back (512 MiB already did in tests), so never send media through
  messages or build big Blobs.
- **ffmpeg's files live on disk.** Segments go
  to OPFS `work/<jobId>/` as they download; the worker mounts them read-only
  at `/in` with Emscripten's WORKERFS (lazy reads from disk-backed `File`s)
  and backs the output file in `/out` with an OPFS sync access handle by
  swapping that MEMFS node's `node_ops`/`stream_ops` (`backWithOpfs`), so
  writes, seeks and the `+faststart` rewrite go straight to disk. The ffmpeg
  call only gets `/in/` and `/out/` prefixed to its file names (`rootArgs`).
  The finished MP4 stays in OPFS `output/<jobId>.mp4`, and its blob: URL
  goes to `chrome.downloads`. Work folders are removed when the remuxer is
  disposed, outputs on `releaseOutput` or failure/cancel, leftovers of both
  when the next job starts. Measured on a 2.16 GiB stream: largest Chrome
  process 747 MiB (473 MiB for a 148 MB video); disk use is about twice the
  video during conversion, then just the MP4. This is the one conversion
  method; keep it. `FileSystemSyncAccessHandle` is declared in
  `src/types/opfs-sync.d.ts` because TypeScript only ships it in the
  webworker lib.
- **Disk space** (`src/lib/pipeline/space.ts`). The manifest asks for
  `unlimitedStorage`, so Chrome's OPFS quota for the extension tracks free
  disk (checked: quota reported = free space of the profile's disk) instead
  of a per-origin share. The job checks `navigator.storage.estimate()`
  before downloading (exact for byte ranges) and again after the first 3
  segments, against a lower-bound size estimate (`estimateTotalBytes`: per
  track, average of finished segments times those left; unknown groups
  count 0, so it never refuses wrongly), needing room for the segments plus
  the MP4. Any `QuotaExceededError` (also as text from the
  worker) becomes one "Not enough disk space ... Free up disk space and try
  again" failure instead of per-segment errors. The Downloads copy Chrome
  makes at the end is not counted.
- **Pipeline:** `planTrack` (`src/lib/pipeline/remux.ts`) turns a media
  playlist into a download list plus a playlist copy pointing at local names
  → N parallel fetches with per-file retry (byte ranges via `Range`, sliced
  locally if the server ignores it) → AES-128 decrypt via WebCrypto → content
  sniffed (`sniff.ts`: MPEG-TS, MP4 boxes or packed audio) → written to
  the job's OPFS work folder → ffmpeg → file download. Keep the "all files or
  no output" rule from `urls.fsx`.
- **What ffmpeg is given:** video segments keep `urls.fsx`'s
  `segment_<n>.ts` names (`.m4s` for fMP4); init sections become
  `init_<k>.mp4`. The copy drops `#EXT-X-KEY` (already decrypted) and
  `#EXT-X-BYTERANGE` (each range is its own file) and rewrites `#EXT-X-MAP`.
  Discontinuities pass through to ffmpeg. Any codec is accepted.
- **Separate audio renditions** (`#EXT-X-MEDIA TYPE=AUDIO` with a URI, common
  with CMAF) are the first deviation from the `urls.fsx` call, approved by the
  user as an option: the popup shows an audio picker (default `DEFAULT=YES`,
  else the first) only when the chosen variant has them, and `ffmpegArgs(true)`
  adds `-i audio-local.m3u8` and maps `1:a:0` instead of `0:a:0`. Without
  separate audio, `FFMPEG_ARGS` is used unchanged.
- **Subtitles** (WebVTT), the second approved deviation: the SW also detects
  `.vtt` responses (`isSubtitleResponse`, path or `text/vtt`) per tab, kept
  apart from playlists (`subs:<tabId>`). The job form lists them only when
  some were seen (`SubtitlePicker`: rows like the playlist list, a checkbox
  and a view button, no download button; none ticked by default).
  `JobSpec.subtitleUrls` are fetched whole as `subtitles_<k>.vtt` (sniffed
  for `WEBVTT`; a failure fails the job), and `ffmpegArgs(audio, subs)` adds
  each as an input, maps `N:s:0`, adds `-c:s mov_text` (MP4's text format;
  video/audio still copied) and names the track with `handler_name` (MP4
  drops `title`). Cue times are kept as in the file; both the system ffmpeg
  and ffmpeg.wasm keep a first cue at 5 s at 5 s (tested). With no subtitles
  ticked, the call is unchanged. Chrome's player does not show MP4 text
  tracks; VLC, mpv and QuickTime do. Subtitle renditions inside HLS
  (`TYPE=SUBTITLES`) are not handled.
- **URL prefix** (`src/lib/hls/prefix.ts`): an optional field in the job
  form. When set, relative segment and `#EXT-X-MAP` URIs of both playlists
  become `prefix + uri` (plain text join) instead of resolving against the
  playlist URL; absolute URIs, keys and master playlist entries are not
  changed. `JobSpec.uriPrefix`, checked by the popup and again by the SW.
- **The page's request headers are replayed** on the extension's own
  requests (`src/lib/headers.ts`, `src/sw/headers.ts`), because some sites
  check Origin, User-Agent and the like. The SW captures them with
  `webRequest.onSendHeaders` (`extraHeaders`, so Origin/Referer/Cookie show)
  and keeps them on each detected playlist; `fetch` may not set Origin,
  Referer, User-Agent or Cookie, so `declarativeNetRequest` session rules
  (`declarativeNetRequestWithHostAccess`) set them on requests from the
  extension outside tabs: one rule per inspect/source fetch (exact URL), one
  for the running job, removed when the job ends (`setJob`). Host, Range,
  connection and conditional headers are not replayed. Pasted URLs have no
  headers. The e2e test checks Origin, User-Agent and a custom header
  arrive on every segment request.
- **Scaffold: WXT 0.21.5** (pinned; 0.x can break), `srcDir: "src"`,
  auto-imports off (`imports: false`): import `browser` from `wxt/browser`
  and `defineBackground` from `wxt/utils/define-background` explicitly. Run
  `npx wxt prepare` after adding an entrypoint so `getURL` path types update.
- Tests run the same `FFMPEG_ARGS` through the system ffmpeg
  (`test/helpers/node-remuxer.ts`), and the e2e suite runs ffmpeg.wasm in
  Chromium. Fixtures cover TS, mid-GOP cuts (`midgop`, like the real
  streams), fMP4, byte ranges, discontinuities and separate audio
  (`sepaudio`); the test server answers `Range` (and ignores it under
  `/norange/`). Python's `serve-fixtures.sh` ignores `Range`, which the
  slicing fallback covers. The e2e `midgop` test compares decoded frames
  with the system ffmpeg's output, not packet timing (ffmpeg.wasm is an
  older ffmpeg, so its muxer differs in detail). Compare
  output with `scripts/compare.sh`. Check duration in Chrome too: ffprobe
  ignores the MP4 header field that Chrome shows.

Assumptions in `urls.fsx` the extension must not inherit: segment lines are
absolute URLs (resolve relative URIs against the playlist URL), the playlist is
a media playlist (handle master playlists by picking a variant), segments are
MPEG-TS, and AES-128 `#EXT-X-KEY` segments may occur. Still refused: live
playlists (no `#EXT-X-ENDLIST`), SAMPLE-AES and DRM key formats, and an
encrypted `#EXT-X-MAP` without an IV.

## Tooling

- `npm install` once. `npm run format` / `npm run format:check` run Prettier
  over the repo.
- A `PostToolUse` hook (`.claude/settings.json` →
  `.claude/hooks/format.sh`) runs Prettier on every file Claude edits, then
  ESLint on JS/TS files once an `eslint.config.*` exists. Any failure is fed
  back with exit code 2: fix the reported problem, do not work around the hook.
- **Downloaded MPEG-TS segments use the `.ts` extension too.** They are kept
  out of Prettier by `segment_*.ts` in `.prettierignore`, and ESLint,
  `tsconfig.json` and the Vitest configs exclude them too. Never name source
  files `segment_*`.

## Code rules (extension)

Formatting:

- Prettier decides all formatting; its defaults are used on purpose (empty
  `.prettierrc.json`). Don't hand-format or argue with its output.
- ESLint is for correctness only: put `eslint-config-prettier` last in the
  config to turn off style rules. Don't add `eslint-plugin-prettier`; the
  Prettier docs advise against it.

TypeScript:

- All extension code is TypeScript (`.ts`/`.tsx`); plain `.js` only for config
  files that tools require as JS.
- Pin **TypeScript 6.0.x**. typescript-eslint 8.x supports `<6.1`, so
  TypeScript 7 would break type-aware linting. Upgrade only when
  typescript-eslint's peer range allows it.
- `tsconfig`: extend WXT's generated config and turn on `strict`,
  `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
  `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`.
- ESLint flat config (`eslint.config.mjs` with `defineConfig` from
  `eslint/config`): `tseslint.configs.strictTypeChecked` +
  `stylisticTypeChecked`, `parserOptions.projectService: true`, plus
  `@typescript-eslint/no-unsafe-type-assertion: "error"` (not in the strict
  set) and `linterOptions.reportUnusedDisableDirectives: "error"`.

No `any`, ever:

- No `any` written anywhere, including `as any`, `any[]` and generic
  defaults. `strictTypeChecked` enforces `no-explicit-any` and the
  `no-unsafe-*` rules that stop `any` leaking in from libraries.
- No `eslint-disable` for those rules and no `@ts-ignore` /
  `@ts-expect-error` to silence type errors. If a type is hard to express,
  stop and ask instead of escaping.
- Untrusted or untyped values (`JSON.parse`, `fetch().json()`, `catch (e)`,
  `chrome.runtime` messages, `chrome.storage` reads) come in as `unknown` and
  are narrowed with type guards before use.
- Messages between service worker, popup and offscreen document are
  one discriminated union per channel, so both sides are checked.
