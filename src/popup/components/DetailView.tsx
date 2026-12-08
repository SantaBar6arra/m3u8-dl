import type { InspectResult } from "../../messages/popup";
import { closeSelection } from "../actions";
import { duration, shortUrl } from "../format";
import type { Selection } from "../state";
import { JobForm } from "./JobForm";
import { MasterPicker } from "./MasterPicker";

/** The opened playlist: variant choice, summary, problems, job form. */
export function DetailView({ sel }: { sel: Selection }) {
  const { info, media } = sel;
  return (
    <section class="detail">
      <div class="crumb">
        <button type="button" class="back" onClick={closeSelection}>
          &lt; Back
        </button>
        <div class="url" title={sel.url}>
          {shortUrl(sel.url)}
        </div>
      </div>
      {info === null ? (
        <p class="muted pulse">Reading the playlist...</p>
      ) : (
        <div class="card">
          {info.kind === "master" && <MasterPicker sel={sel} />}
          {info.kind === "master" && info.defaultIndex === null ? (
            <p class="error">The playlist lists no variants.</p>
          ) : media === null ? (
            <p class="muted pulse">Reading the media playlist...</p>
          ) : (
            <>
              <MediaSummary info={media} />
              {media.kind === "media" && media.problems.length === 0 && (
                <JobForm sel={sel} />
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

function MediaSummary({ info }: { info: InspectResult }) {
  if (info.kind === "error") {
    return <p class="error">{`Cannot read the playlist: ${info.reason}`}</p>;
  }
  if (info.kind === "master") {
    return <p class="muted">Master playlist</p>;
  }
  return (
    <>
      <div class="stats">
        <span class="stat">{`${String(info.segments)} segments`}</span>
        <span class="stat">{duration(info.durationSec)}</span>
        {info.encrypted && <span class="stat">AES-128 encrypted</span>}
      </div>
      {info.problems.length > 0 && (
        <ul class="problems">
          {info.problems.map((p) => (
            <li key={p} class="error">
              {p}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
