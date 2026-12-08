import { closeSource, fail, selectPlaylist } from "../actions";
import { shortUrl } from "../format";
import type { Source } from "../state";
import { DownloadIcon } from "./icons";

/** A playlist's text, read-only, with a way on to downloading it. */
export function SourceView({ src }: { src: Source }) {
  const lines =
    src.text === null ? 0 : src.text.trimEnd().split(/\r?\n/).length;
  return (
    <section class="source">
      <div class="crumb">
        <button type="button" class="back" onClick={closeSource}>
          &lt; Back
        </button>
        <div class="url" title={src.url}>
          {shortUrl(src.url)}
        </div>
        <button
          type="button"
          class="icon"
          title="Download as MP4"
          aria-label={`Download ${shortUrl(src.url)}`}
          onClick={() => {
            selectPlaylist(src.url).catch(fail);
          }}
        >
          <DownloadIcon />
        </button>
      </div>
      {src.error !== null ? (
        <p class="error">{`Cannot read the playlist: ${src.error}`}</p>
      ) : src.text === null ? (
        <p class="muted pulse">Reading the playlist...</p>
      ) : (
        <>
          <textarea
            id="source"
            readOnly
            spellcheck={false}
            wrap="off"
            aria-label="Playlist contents"
            value={src.text}
          />
          <p class="hint">{`${String(lines)} lines`}</p>
        </>
      )}
    </section>
  );
}
