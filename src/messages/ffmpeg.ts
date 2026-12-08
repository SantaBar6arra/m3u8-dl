// Channel 5: offscreen document <-> ffmpeg worker (postMessage, ArrayBuffers
// transferred, not copied). Every request carries an id; replies echo it.
//
// The MP4 never travels as a message: Chrome refuses to postMessage an
// ArrayBuffer of about 2 GiB or more ("size exceeds the supported range").
// The worker writes it to an OPFS file instead (src/lib/pipeline/opfs.ts).

import {
  isArrayOf,
  isInteger,
  isRecord,
  isString,
  isNumber,
} from "../lib/guards";

export interface TextFileMsg {
  name: string;
  text: string;
}

export interface ToFfmpeg {
  type: "run";
  id: number;
  /** The job whose OPFS work folder holds `inputs`; ffmpeg reads them there. */
  jobId: string;
  inputs: string[];
  playlists: TextFileMsg[];
  args: string[];
  /** ffmpeg's output file name, as `args` name it. */
  output: string;
  /** The OPFS file (src/lib/pipeline/opfs.ts) that receives the MP4. */
  outputName: string;
}

export type FromFfmpeg =
  /** ffmpeg succeeded and the MP4 is in the OPFS file, `size` bytes. */
  | { type: "ran"; id: number; size: number }
  | { type: "error"; id: number; message: string };

function isTextFileMsg(x: unknown): x is TextFileMsg {
  return isRecord(x) && isString(x.name) && isString(x.text);
}

export function isToFfmpeg(x: unknown): x is ToFfmpeg {
  return (
    isRecord(x) &&
    x.type === "run" &&
    isInteger(x.id) &&
    isString(x.jobId) &&
    isArrayOf(x.inputs, isString) &&
    isArrayOf(x.playlists, isTextFileMsg) &&
    isArrayOf(x.args, isString) &&
    isString(x.output) &&
    isString(x.outputName)
  );
}

export function isFromFfmpeg(x: unknown): x is FromFfmpeg {
  if (!isRecord(x) || !isInteger(x.id)) {
    return false;
  }
  switch (x.type) {
    case "ran":
      return isNumber(x.size);
    case "error":
      return isString(x.message);
    default:
      return false;
  }
}
