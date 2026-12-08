import { useSignal } from "@preact/signals";
import { fail, selectPlaylist } from "../actions";
import { job } from "../state";

/** Sticky top bar: the brand and a field to open any playlist by URL. */
export function Header() {
  const paste = useSignal("");
  // A job replaces every other view until it is dismissed.
  const busy = job.value !== null;
  return (
    <header class="top">
      <span class="brand">
        m3u8dl<span class="prompt">&gt;</span>
      </span>
      <form
        class="paste"
        onSubmit={(e) => {
          e.preventDefault();
          const url = paste.value.trim();
          if (url !== "") {
            selectPlaylist(url).catch(fail);
          }
        }}
      >
        <input
          type="url"
          id="paste-url"
          placeholder="or paste a playlist URL (.m3u8)"
          aria-label="Playlist URL"
          disabled={busy}
          value={paste.value}
          onInput={(e) => {
            paste.value = e.currentTarget.value;
          }}
        />
        <button type="submit" disabled={busy}>
          Open
        </button>
      </form>
    </header>
  );
}
