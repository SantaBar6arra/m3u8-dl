import { chooseVariant, fail } from "../actions";
import { audioLabel, variantLabel } from "../format";
import { patchSelection, type Selection } from "../state";
import { Field } from "./Field";

/** Variant picker for a master playlist, and the audio picker if needed. */
export function MasterPicker({ sel }: { sel: Selection }) {
  const { info, token } = sel;
  if (info?.kind !== "master") {
    return null;
  }
  const variant =
    sel.variantIndex === null ? undefined : info.variants[sel.variantIndex];
  return (
    <>
      <Field label="Variant">
        <select
          id="variant"
          value={sel.variantIndex === null ? "" : String(sel.variantIndex)}
          onChange={(e) => {
            chooseVariant(token, Number(e.currentTarget.value)).catch(fail);
          }}
        >
          {info.variants.map((v, i) => (
            <option key={v.url} value={String(i)}>
              {variantLabel(v)}
            </option>
          ))}
        </select>
      </Field>
      {variant !== undefined && variant.audio.length > 0 && (
        // Separate audio: ffmpeg gets it as a second input (see remux.ts).
        <Field label="Audio">
          <select
            id="audio"
            value={sel.audioIndex === null ? "" : String(sel.audioIndex)}
            onChange={(e) => {
              patchSelection(token, {
                audioIndex: Number(e.currentTarget.value),
              });
            }}
          >
            {variant.audio.map((a, i) => (
              <option key={a.url} value={String(i)}>
                {audioLabel(a)}
              </option>
            ))}
          </select>
        </Field>
      )}
    </>
  );
}
