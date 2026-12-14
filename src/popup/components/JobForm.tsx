import { normalizeUriPrefix, uriPrefixProblem } from "../../lib/hls/prefix";
import { MAX_CONCURRENCY, MIN_CONCURRENCY } from "../../messages/job";
import { fail, saveConcurrency, startJob } from "../actions";
import { patchSelection, settings, type Selection } from "../state";
import { Field } from "./Field";
import { SubtitlePicker } from "./SubtitlePicker";

/** File name, settings and the start button for a downloadable playlist. */
export function JobForm({ sel }: { sel: Selection }) {
  const { token } = sel;
  const prefix = normalizeUriPrefix(sel.uriPrefix);
  const prefixProblem = prefix === null ? null : uriPrefixProblem(prefix);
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
      <Field label="URL prefix for relative entries (optional)">
        <input
          type="url"
          id="uri-prefix"
          placeholder="https://cdn.example.com/path/"
          spellcheck={false}
          value={sel.uriPrefix}
          onInput={(e) => {
            patchSelection(token, { uriPrefix: e.currentTarget.value });
          }}
        />
      </Field>
      {prefixProblem !== null && <p class="error">{prefixProblem}</p>}
      <SubtitlePicker sel={sel} />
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
      <p class="hint" id="replay-headers">
        {sel.headers.length === 0
          ? "No page request headers captured (pasted URL); requests use the extension's own."
          : `Sends the page's request headers: ${sel.headers
              .map((h) => h.name)
              .join(", ")}`}
      </p>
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
