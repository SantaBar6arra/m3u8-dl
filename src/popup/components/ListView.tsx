import { fail, selectPlaylist, viewSource } from "../actions";
import { shortUrl } from "../format";
import { detected } from "../state";
import { DownloadIcon, EyeIcon } from "./icons";

/** Playlists detected on the tab, each with view and download buttons. */
export function ListView() {
  const list = detected.value;
  return (
    <section class="list">
      <h2>Playlists on this tab</h2>
      {list.length === 0 ? (
        <p class="hint">
          None detected yet. Start the video or reload the page.
        </p>
      ) : (
        <ul class="detected">
          {list.map((d) => {
            const name = shortUrl(d.url);
            return (
              <li key={d.url} class="entry">
                <span class="entry-url" title={d.url}>
                  {name}
                </span>
                <button
                  type="button"
                  class="icon"
                  title="View the playlist's contents"
                  aria-label={`View ${name}`}
                  onClick={() => {
                    viewSource(d.url).catch(fail);
                  }}
                >
                  <EyeIcon />
                </button>
                <button
                  type="button"
                  class="icon"
                  title="Download as MP4"
                  aria-label={`Download ${name}`}
                  onClick={() => {
                    selectPlaylist(d.url).catch(fail);
                  }}
                >
                  <DownloadIcon />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
