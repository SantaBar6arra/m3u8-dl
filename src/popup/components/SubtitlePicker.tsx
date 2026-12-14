import { fail, toggleSubtitle, viewSource } from "../actions";
import { shortUrl } from "../format";
import { subtitles, type Selection } from "../state";
import { EyeIcon } from "./icons";

/**
 * The tab's detected subtitle files, each one optional: ticked ones become
 * subtitle tracks of the MP4. Shown only when the tab loaded any. Rows look
 * like the playlist list's, with a view button but no download button.
 */
export function SubtitlePicker({ sel }: { sel: Selection }) {
  const list = subtitles.value;
  if (list.length === 0) {
    return null;
  }
  return (
    <div class="field">
      <span class="field-label">Subtitles (optional)</span>
      <ul class="detected" id="subtitles">
        {list.map((s) => {
          const name = shortUrl(s.url);
          return (
            <li key={s.url} class="entry">
              <label class="entry-pick" title={s.url}>
                <input
                  type="checkbox"
                  class="subtitle-pick"
                  aria-label={`Add subtitles ${name}`}
                  checked={sel.subtitleUrls.includes(s.url)}
                  onChange={(e) => {
                    toggleSubtitle(sel.token, s.url, e.currentTarget.checked);
                  }}
                />
                <span class="entry-url">{name}</span>
              </label>
              <button
                type="button"
                class="icon"
                title="View the subtitle file's contents"
                aria-label={`View ${name}`}
                onClick={() => {
                  viewSource(s.url, "subtitles").catch(fail);
                }}
              >
                <EyeIcon />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
