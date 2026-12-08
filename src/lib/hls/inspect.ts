import type { InspectResult, VariantInfo } from "../../messages/popup";
import { isEncrypted, totalDuration, unsupportedFeatures } from "./check";
import { parsePlaylist } from "./parse";
import { audioFor, pickDefaultAudio, pickDefaultVariant } from "./variant";

/** What the popup shows about a playlist, from its text. */
export function describePlaylist(text: string, url: string): InspectResult {
  const parsed = parsePlaylist(text, url);
  if (!parsed.ok) {
    return { kind: "error", url, reason: parsed.error };
  }
  const p = parsed.playlist;
  if (p.kind === "media") {
    return {
      kind: "media",
      url,
      segments: p.segments.length,
      durationSec: totalDuration(p),
      encrypted: isEncrypted(p),
      problems: unsupportedFeatures(p),
    };
  }
  const variants: VariantInfo[] = p.variants.map((v) => {
    const audio = audioFor(v, p);
    return {
      url: v.url,
      bandwidth: v.bandwidth,
      resolution: v.resolution
        ? `${String(v.resolution.width)}x${String(v.resolution.height)}`
        : null,
      codecs: v.codecs.join(", "),
      audio: audio.map((a) => ({
        name: a.name,
        language: a.language,
        url: a.url,
      })),
      defaultAudio: pickDefaultAudio(audio),
    };
  });
  return {
    kind: "master",
    url,
    variants,
    defaultIndex: pickDefaultVariant(p),
  };
}
