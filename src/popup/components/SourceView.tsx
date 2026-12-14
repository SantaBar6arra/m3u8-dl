import { closeSource, fail, selectPlaylist } from "../actions";
import { shortUrl } from "../format";
import type { Source } from "../state";
import { DownloadIcon } from "./icons";

/**
 * A playlist's or subtitle file's text, read-only; a playlist also gets a
 * way on to downloading it.
 */
export function SourceView({ src }: { src: Source }) {
  const lines =
    src.text === null ? 0 : src.text.trimEnd().split(/\r?\n/).length;
  const what = src.kind === "playlist" ? "playlist" : "subtitle file";
  return (
    <section class="source">
      <div class="crumb">
        <button type="button" class="back" onClick={closeSource}>
          &lt; Back
        </button>
        <div class="url" title={src.url}>
          {shortUrl(src.url)}
        </div>
        {src.kind === "playlist" && (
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
        )}
      </div>
      {src.error !== null ? (
        <p class="error">{`Cannot read the ${what}: ${src.error}`}</p>
      ) : src.text === null ? (
        <p class="muted pulse">{`Reading the ${what}...`}</p>
      ) : (
        <>
          <textarea
            id="source"
            readOnly
            spellcheck={false}
            wrap="off"
            aria-label={
              src.kind === "playlist"
                ? "Playlist contents"
                : "Subtitle contents"
            }
            value={src.text}
          />
          <p class="hint">{`${String(lines)} lines`}</p>
        </>
      )}
    </section>
  );
}
