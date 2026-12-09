import { defineConfig } from "wxt";

// Host permissions (decision D3 in the plan): `<all_urls>` for now, because
// the CDN that will serve the streams is still being built and its domains
// are unknown. TODO: narrow this to the site, CDN and AES key hosts once they
// are known. It is the only place host access is granted.
const HOST_PERMISSIONS = ["<all_urls>"];

// Dev builds (`wxt` / `npm run dev`) also get localhost for the test fixture
// server (decision D11). Redundant while HOST_PERMISSIONS is `<all_urls>`.
const DEV_HOST_PERMISSIONS = ["http://localhost/*", "http://127.0.0.1/*"];

export default defineConfig({
  srcDir: "src",
  // Explicit imports everywhere; no generated globals for ESLint to trip on.
  imports: false,
  manifest: ({ command }) => ({
    name: "m3u8dl",
    description: "Detects HLS playlists and saves them as a single MP4.",
    minimum_chrome_version: "116",
    // declarativeNetRequestWithHostAccess: replays the page's request headers
    // (Origin, User-Agent, ...) on the extension's own requests; it only
    // acts where host permissions allow and adds no install warning.
    // unlimitedStorage: segments and the MP4 are kept in OPFS while a job
    // runs (about twice the video); without it Chrome's per-origin quota
    // stops large videos well before the disk is full.
    permissions: [
      "webRequest",
      "declarativeNetRequestWithHostAccess",
      "offscreen",
      "downloads",
      "storage",
      "unlimitedStorage",
    ],
    host_permissions:
      command === "serve"
        ? [...HOST_PERMISSIONS, ...DEV_HOST_PERMISSIONS]
        : HOST_PERMISSIONS,
    action: { default_title: "m3u8dl" },
    // ffmpeg.wasm: extension pages may only compile WebAssembly with
    // 'wasm-unsafe-eval'. It does not allow eval() of JavaScript.
    content_security_policy: {
      extension_pages:
        "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
    },
  }),
});
