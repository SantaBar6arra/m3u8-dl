# m3u8-dl

Turns an HLS stream (an `.m3u8` playlist plus its segments) into a single
`.mp4`, without re-encoding. Meant for streams from sites you own or are
allowed to download from.

The repository has two tools:

- **A Chrome extension** (`src/`) that detects `.m3u8` playlists on the page
  you are viewing, downloads every segment and remuxes them to `.mp4` with
  ffmpeg.wasm, all inside the browser.
- **`urls.fsx`**, an F# script and the predecessor of the extension. It still
  works on its own: give it a playlist file you have already downloaded and
  it does the same job locally with your system ffmpeg.

## Chrome extension

Requirements: Node.js and npm.

```sh
npm install
npm run build        # output in .output/chrome-mv3
```

Load it in Chrome: open `chrome://extensions`, turn on Developer mode, click
**Load unpacked** and pick `.output/chrome-mv3`. After a rebuild, press the
reload icon on the extension's card.

Usage: open the page with the video and start playback, then open the
extension's popup. Detected playlists are listed there (you can also paste a
playlist URL). Pick one and press download; the finished `.mp4` is saved
through Chrome's downloads.

What it handles: master playlists (you pick a variant, and an audio track
when the stream has separate audio), relative segment URLs, MPEG-TS and fMP4
segments, byte ranges, discontinuities and AES-128 encryption. WebVTT
(`.vtt`) files the page loaded are listed as optional subtitles on the
download form; ticked ones become subtitle tracks in the `.mp4` (shown by
VLC, mpv or QuickTime; Chrome's own player ignores them). It refuses
live playlists (no `#EXT-X-ENDLIST`), SAMPLE-AES and DRM. If any segment
still fails after retries, no file is produced.

## `urls.fsx` (standalone script)

The original tool. Use it when you already have the `.m3u8` file on disk, for
example saved from the browser's DevTools Network tab, and don't want to go
through the browser.

Requirements: the .NET SDK (for `dotnet fsi`) and `ffmpeg` on `PATH`.

```sh
./urls.fsx -p path/to/index.m3u8 [-o mp4dir] [-t threads] [--keep]
# or: dotnet fsi urls.fsx -p path/to/index.m3u8
```

| Option             | Meaning                                            |
| ------------------ | -------------------------------------------------- |
| `-p`, `--playlist` | the playlist file (required)                       |
| `-o`, `--out`      | directory the `.mp4` goes into (default `./mp4`)   |
| `-t`, `--threads`  | segments fetched in parallel (default 4)           |
| `-k`, `--keep`     | keep the downloaded segments and the playlist copy |

What it does:

1. Copies the playlist to `<name>-local.m3u8`; the original is not modified.
2. Downloads every line that is an absolute `http(s)` URL as
   `segment_<n>.ts` next to the playlist, in parallel, then retries failures
   once.
3. Stops without converting if anything is still missing.
4. Points the copy at the local files and remuxes it with ffmpeg (stream
   copy). The `.mp4` is named after the playlist's folder.
5. Deletes the segments and the copy unless `--keep` is given.

Limits: the playlist must be a media playlist (not a master playlist) whose
segment lines are absolute URLs to MPEG-TS segments. For anything else, use
the extension.

## Development

```sh
npm run dev          # dev build with reload, opens a Chrome
npm run check        # format check, typecheck, lint, unit + integration tests
npm run test:e2e     # Playwright tests against the built extension
```

The integration tests need `ffmpeg`; the e2e tests need
`npx playwright install chromium` and a system Google Chrome. See `CLAUDE.md`
for the architecture, design decisions and full command list.
