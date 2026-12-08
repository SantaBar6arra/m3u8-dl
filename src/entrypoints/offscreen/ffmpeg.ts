// Remuxer backed by ffmpeg.wasm in src/workers/ffmpeg.worker.ts. Downloads
// are written to the job's OPFS work folder as they arrive and ffmpeg reads
// them from there. The worker leaves the MP4 in an OPFS file named after the
// job, which comes back as a disk-backed File.

import {
  isFromFfmpeg,
  type FromFfmpeg,
  type ToFfmpeg,
} from "../../messages/ffmpeg";
import {
  outputFile,
  outputFileName,
  removeWork,
  writeWorkFile,
} from "../../lib/pipeline/opfs";
import { OUTPUT_FILE, type Remuxer } from "../../lib/pipeline/remux";

interface Pending {
  resolve: (msg: FromFfmpeg) => void;
  reject: (e: Error) => void;
}

export function createWasmRemuxer(jobId: string): Remuxer {
  const worker = new Worker(
    new URL("../../workers/ffmpeg.worker.ts", import.meta.url),
    { type: "module" },
  );
  const pending = new Map<number, Pending>();
  let nextId = 0;
  let broken: Error | null = null;
  const inputs: string[] = [];

  function failAll(e: Error): void {
    broken ??= e;
    for (const p of pending.values()) {
      p.reject(e);
    }
    pending.clear();
  }

  worker.addEventListener("message", (event: MessageEvent<unknown>) => {
    const msg = event.data;
    if (!isFromFfmpeg(msg)) {
      failAll(new Error("malformed message from the ffmpeg worker"));
      return;
    }
    const p = pending.get(msg.id);
    if (p === undefined) {
      if (msg.type === "error") {
        failAll(new Error(msg.message));
      }
      return;
    }
    pending.delete(msg.id);
    if (msg.type === "error") {
      p.reject(new Error(msg.message));
    } else {
      p.resolve(msg);
    }
  });
  worker.addEventListener("error", (e) => {
    failAll(new Error(`ffmpeg worker crashed: ${e.message || "unknown"}`));
  });

  function send(msg: ToFfmpeg): Promise<FromFfmpeg> {
    if (broken !== null) {
      return Promise.reject(broken);
    }
    return new Promise((resolve, reject) => {
      pending.set(msg.id, { resolve, reject });
      worker.postMessage(msg);
    });
  }

  return {
    async addFile(name, bytes) {
      await writeWorkFile(jobId, name, bytes);
      inputs.push(name);
    },
    async remux(playlists, args) {
      const outputName = outputFileName(jobId);
      const reply = await send({
        type: "run",
        id: nextId++,
        jobId,
        inputs,
        playlists: playlists.map((p) => ({ name: p.name, text: p.text })),
        args: [...args],
        output: OUTPUT_FILE,
        outputName,
      });
      const file = await outputFile(outputName);
      if (reply.type !== "ran" || file.size !== reply.size) {
        throw new Error("the ffmpeg output was not stored completely");
      }
      return file;
    },
    dispose() {
      worker.terminate();
      failAll(new Error("ffmpeg was stopped"));
      // The segments are no longer needed once the MP4 exists (or failed).
      void removeWork(jobId);
    },
  };
}
