// ffmpeg worker: runs the single-threaded ffmpeg.wasm core and speaks
// ToFfmpeg / FromFfmpeg with the offscreen document.
//
// It replaces @ffmpeg/ffmpeg's own worker, whose single postMessage of the
// output Chrome rejects at about 2 GiB, and lets ffmpeg's files live on disk.
// The core is loaded the same way @ffmpeg/ffmpeg loads it. The inputs are
// OPFS files of the job's work folder, mounted read-only at /in with
// WORKERFS (read lazily from disk); the output file in /out is backed by an
// OPFS sync access handle, so ffmpeg's writes, seeks and +faststart reads go
// straight to disk. RAM stays small whatever the video's size.
//
// The project's lib is DOM, so `self` is typed as Window here; its
// postMessage(message, { transfer }) and "message" event have the same shape
// in a dedicated worker.

import coreURL from "@ffmpeg/core?url";
import wasmURL from "@ffmpeg/core/wasm?url";
import type {
  FFmpegCoreModule,
  FFmpegCoreModuleFactory,
  FS,
} from "@ffmpeg/types";
import { errorMessage, isRecord } from "../lib/guards";
import { outputDir, removeOutput, workFiles } from "../lib/pipeline/opfs";
import { rootArgs } from "../lib/pipeline/remux";
import { isToFfmpeg, type FromFfmpeg, type ToFfmpeg } from "../messages/ffmpeg";

/** Emscripten FS internals the output file plugs into (MEMFS node shape). */
interface FileAttr {
  size: number;
}
interface EmNode {
  mode: number;
  node_ops: {
    getattr: (node: EmNode) => FileAttr;
    setattr: (node: EmNode, attr: { size?: number }) => void;
  };
  stream_ops: StreamOps;
}
interface EmStream {
  position: number;
  node: EmNode;
}
interface StreamOps {
  llseek(stream: EmStream, offset: number, whence: number): number;
  read(
    stream: EmStream,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): number;
  write(
    stream: EmStream,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): number;
}
interface NodeFs {
  lookupPath(path: string): { node: unknown };
  mkdir(path: string): void;
}

function hasNodeApi(fs: FS): fs is FS & NodeFs {
  const f: object = fs;
  return (
    "lookupPath" in f &&
    typeof f.lookupPath === "function" &&
    "mkdir" in f &&
    typeof f.mkdir === "function"
  );
}

function isEmNode(x: unknown): x is EmNode {
  return (
    isRecord(x) &&
    typeof x.mode === "number" &&
    isRecord(x.node_ops) &&
    typeof x.node_ops.getattr === "function" &&
    typeof x.node_ops.setattr === "function"
  );
}

const SEEK_CUR = 1;
const SEEK_END = 2;

/**
 * Makes the (empty, in-memory) file at `path` a window onto `handle`: every
 * read, write, seek, stat and truncate goes to the OPFS file instead.
 */
function backWithOpfs(
  fs: FS & NodeFs,
  path: string,
  handle: FileSystemSyncAccessHandle,
): void {
  const node = fs.lookupPath(path).node;
  if (!isEmNode(node)) {
    throw new Error("unexpected ffmpeg file system node");
  }
  const { getattr } = node.node_ops;
  node.node_ops = {
    ...node.node_ops,
    getattr: (n) => ({ ...getattr(n), size: handle.getSize() }),
    setattr: (_n, attr) => {
      if (attr.size !== undefined) {
        handle.truncate(attr.size);
      }
    },
  };
  node.stream_ops = {
    llseek: (stream, offset, whence) => {
      let position = offset;
      if (whence === SEEK_CUR) {
        position += stream.position;
      } else if (whence === SEEK_END) {
        position += handle.getSize();
      }
      if (position < 0) {
        throw new Error("negative seek in the output file");
      }
      return position;
    },
    read: (_s, buffer, offset, length, position) =>
      handle.read(buffer.subarray(offset, offset + length), { at: position }),
    write: (_s, buffer, offset, length, position) =>
      handle.write(buffer.subarray(offset, offset + length), {
        at: position,
      }),
  };
}

function isFactory(x: unknown): x is FFmpegCoreModuleFactory {
  return typeof x === "function";
}

function post(msg: FromFfmpeg): void {
  self.postMessage(msg);
}

const log: string[] = [];
let corePromise: Promise<FFmpegCoreModule> | null = null;

async function loadCore(): Promise<FFmpegCoreModule> {
  const core = new URL(coreURL, location.href).href;
  const wasm = new URL(wasmURL, location.href).href;
  const mod: unknown = await import(/* @vite-ignore */ core);
  if (!isRecord(mod) || !isFactory(mod.default)) {
    throw new Error("ffmpeg core did not load");
  }
  // The core finds its .wasm through this hash, as in @ffmpeg/ffmpeg.
  const hash = btoa(JSON.stringify({ wasmURL: wasm, workerURL: "" }));
  const ffmpeg = await mod.default({ mainScriptUrlOrBlob: `${core}#${hash}` });
  ffmpeg.setLogger(({ message }) => {
    log.push(message);
    if (log.length > 50) {
      log.shift();
    }
  });
  return ffmpeg;
}

function exec(ffmpeg: FFmpegCoreModule, args: readonly string[]): void {
  ffmpeg.setTimeout(-1);
  ffmpeg.exec(...args);
  const code = ffmpeg.ret;
  ffmpeg.reset();
  if (code !== 0) {
    throw new Error(
      `ffmpeg exited with ${String(code)}\n${log.slice(-5).join("\n")}`,
    );
  }
}

const IN = "/in";
const OUT = "/out";

async function run(msg: ToFfmpeg): Promise<void> {
  corePromise ??= loadCore();
  const ffmpeg = await corePromise;
  const { FS: fs } = ffmpeg;
  if (!hasNodeApi(fs)) {
    throw new Error("ffmpeg core has no node file API");
  }
  const blobs: { name: string; data: Blob }[] = await workFiles(
    msg.jobId,
    msg.inputs,
  );
  for (const p of msg.playlists) {
    blobs.push({ name: p.name, data: new Blob([p.text]) });
  }
  const handle = await (
    await outputDir()
  ).getFileHandle(msg.outputName, { create: true });
  const access = await handle.createSyncAccessHandle();
  const outPath = `${OUT}/${msg.output}`;
  let size: number;
  try {
    fs.mkdir(IN);
    fs.mkdir(OUT);
    fs.mount(fs.filesystems.WORKERFS, { blobs }, IN);
    fs.writeFile(outPath, "");
    backWithOpfs(fs, outPath, access);
    try {
      exec(ffmpeg, rootArgs(msg.args, msg.output, IN, OUT));
    } finally {
      fs.unmount(IN);
      fs.rmdir(IN);
      fs.unlink(outPath);
      fs.rmdir(OUT);
    }
    access.flush();
    size = access.getSize();
  } catch (e) {
    access.close();
    await removeOutput(msg.outputName);
    throw e;
  }
  access.close();
  post({ type: "ran", id: msg.id, size });
}

// Messages are handled one at a time, in arrival order.
let queue: Promise<void> = Promise.resolve();

self.addEventListener("message", (event: MessageEvent<unknown>) => {
  const msg = event.data;
  if (!isToFfmpeg(msg)) {
    post({ type: "error", id: -1, message: "malformed ffmpeg message" });
    return;
  }
  queue = queue.then(() =>
    run(msg).catch((e: unknown) => {
      post({ type: "error", id: msg.id, message: errorMessage(e) });
    }),
  );
});
