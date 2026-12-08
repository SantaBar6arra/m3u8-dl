// The extension's origin private file system (OPFS), which lives on disk.
//
//   output/<jobId>.mp4      finished MP4s waiting for chrome.downloads
//   work/<jobId>/<name>     downloaded segments, read by ffmpeg in place
//
// Large data cannot go through memory: Chrome rejects a postMessage of
// ~2 GiB or more, large in-memory Blobs fail to read back, and holding a
// whole video in RAM exhausts small machines. A File from OPFS is
// disk-backed, and a blob: URL to it downloads like any other.
//
// Usable from the offscreen document and from the ffmpeg worker.

const OUTPUT_DIR = "output";
const WORK_DIR = "work";

export function outputFileName(jobId: string): string {
  return `${jobId}.mp4`;
}

async function dir(
  path: readonly string[],
  create: boolean,
): Promise<FileSystemDirectoryHandle> {
  let d = await navigator.storage.getDirectory();
  for (const name of path) {
    d = await d.getDirectoryHandle(name, { create });
  }
  return d;
}

export function outputDir(): Promise<FileSystemDirectoryHandle> {
  return dir([OUTPUT_DIR], true);
}

/** The finished output as a disk-backed File. */
export async function outputFile(name: string): Promise<File> {
  const handle = await (await outputDir()).getFileHandle(name);
  return handle.getFile();
}

export async function removeOutput(name: string): Promise<void> {
  const d = await outputDir();
  await d.removeEntry(name).catch(() => undefined);
}

/** A job's folder of downloaded segments. */
export function workDir(
  jobId: string,
  create = false,
): Promise<FileSystemDirectoryHandle> {
  return dir([WORK_DIR, jobId], create);
}

export async function writeWorkFile(
  jobId: string,
  name: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<void> {
  const handle = await (
    await workDir(jobId, true)
  ).getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(bytes);
    await writable.close();
  } catch (e) {
    await writable.abort().catch(() => undefined);
    throw e;
  }
}

/** The downloaded segments, as disk-backed Files, by name. */
export async function workFiles(
  jobId: string,
  names: readonly string[],
): Promise<{ name: string; data: File }[]> {
  const d = await workDir(jobId);
  return Promise.all(
    names.map(async (name) => ({
      name,
      data: await (await d.getFileHandle(name)).getFile(),
    })),
  );
}

export async function removeWork(jobId: string): Promise<void> {
  const d = await dir([WORK_DIR], true);
  await d.removeEntry(jobId, { recursive: true }).catch(() => undefined);
}

/** Drops all stored outputs and work folders, e.g. after a crash. */
export async function removeAll(keepOutputs: boolean): Promise<void> {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry(WORK_DIR, { recursive: true }).catch(() => undefined);
  if (!keepOutputs) {
    await root
      .removeEntry(OUTPUT_DIR, { recursive: true })
      .catch(() => undefined);
  }
}
