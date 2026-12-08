// The Remuxer the Node tests use: a temp directory and the system ffmpeg,
// run with the same arguments that the extension gives ffmpeg.wasm.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { OUTPUT_FILE, type Remuxer } from "../../src/lib/pipeline/remux";

export function createNodeRemuxer(): Remuxer {
  const dir = mkdtempSync(path.join(tmpdir(), "m3u8dl-remux-"));
  return {
    addFile(name, bytes) {
      writeFileSync(path.join(dir, name), bytes);
      return Promise.resolve();
    },
    remux(playlists, args) {
      for (const p of playlists) {
        writeFileSync(path.join(dir, p.name), p.text);
      }
      const r = spawnSync("ffmpeg", ["-nostats", ...args], {
        cwd: dir,
        encoding: "utf8",
      });
      if (r.status !== 0) {
        return Promise.reject(
          new Error(`ffmpeg exited with ${String(r.status)}\n${r.stderr}`),
        );
      }
      const out = readFileSync(path.join(dir, OUTPUT_FILE));
      return Promise.resolve(new Blob([out], { type: "video/mp4" }));
    },
    dispose() {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
