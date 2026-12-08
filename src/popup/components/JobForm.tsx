import { MAX_CONCURRENCY, MIN_CONCURRENCY } from "../../messages/job";
import { fail, saveConcurrency, startJob } from "../actions";
import { patchSelection, settings, type Selection } from "../state";
import { Field } from "./Field";

/** File name, settings and the start button for a downloadable playlist. */
export function JobForm({ sel }: { sel: Selection }) {
  const { token } = sel;
  return (
    <>
      <Field label="File name">
        <input
          type="text"
          id="filename"
          value={sel.filename}
          onInput={(e) => {
            patchSelection(token, { filename: e.currentTarget.value });
          }}
        />
      </Field>
      <Field label="Parallel downloads">
        <input
          type="number"
          id="concurrency"
          min={MIN_CONCURRENCY}
          max={MAX_CONCURRENCY}
          value={settings.value.concurrency}
          onChange={(e) => {
            saveConcurrency(Number(e.currentTarget.value)).catch(fail);
          }}
        />
      </Field>
      <button
        type="button"
        id="start"
        class="primary wide"
        onClick={() => {
          startJob(sel).catch(fail);
        }}
      >
        Download MP4
      </button>
    </>
  );
}
