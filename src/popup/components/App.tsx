import { error, job, loaded, selection, source } from "../state";
import { DetailView } from "./DetailView";
import { Header } from "./Header";
import { JobView } from "./JobView";
import { ListView } from "./ListView";
import { SourceView } from "./SourceView";

/** Root: header, the one view that applies, and the last error. */
export function App() {
  return (
    <>
      <Header />
      <CurrentView />
      {error.value !== null && (
        <p class="error banner" id="error">
          {error.value}
        </p>
      )}
    </>
  );
}

/**
 * A job takes precedence, then the viewer (it can be opened over a playlist
 * to look at a subtitle file), an opened playlist, the list.
 */
function CurrentView() {
  const j = job.value;
  const sel = selection.value;
  const src = source.value;
  if (!loaded.value) {
    return <p class="muted pulse">Loading...</p>;
  }
  if (j !== null) {
    return <JobView job={j} />;
  }
  if (src !== null) {
    return <SourceView src={src} />;
  }
  if (sel !== null) {
    return <DetailView sel={sel} />;
  }
  return <ListView />;
}
