import type { AudioRendition, MasterPlaylist, Variant } from "./types";

/**
 * Index of the default variant: highest bandwidth, ties broken by larger
 * resolution. Null if there are no variants. Every codec is accepted: ffmpeg
 * copies the streams as they are.
 */
export function pickDefaultVariant(master: MasterPlaylist): number | null {
  let best: number | null = null;
  const pixels = (v: Variant): number =>
    v.resolution ? v.resolution.width * v.resolution.height : 0;
  master.variants.forEach((v, i) => {
    const b = best === null ? undefined : master.variants[best];
    if (
      b === undefined ||
      v.bandwidth > b.bandwidth ||
      (v.bandwidth === b.bandwidth && pixels(v) > pixels(b))
    ) {
      best = i;
    }
  });
  return best;
}

/**
 * The separate audio renditions a variant can be paired with: those of its
 * AUDIO group that have their own playlist. Empty when the audio is muxed into
 * the variant's own segments, which is the urls.fsx case.
 */
export function audioFor(v: Variant, master: MasterPlaylist): AudioRendition[] {
  return v.audioGroup === null
    ? []
    : master.audio.filter((a) => a.groupId === v.audioGroup);
}

/** DEFAULT=YES, else the first. Null when `renditions` is empty. */
export function pickDefaultAudio(
  renditions: readonly AudioRendition[],
): number | null {
  if (renditions.length === 0) {
    return null;
  }
  const i = renditions.findIndex((a) => a.isDefault);
  return i === -1 ? 0 : i;
}
