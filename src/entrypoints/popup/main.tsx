// Popup entrypoint: mounts the view and starts loading. The popup is a pure
// view (decision D8); its state, actions and components are in src/popup/.

import { render } from "preact";
import { browser } from "wxt/browser";
import { fail, handlePushedMessage, loadTabState } from "../../popup/actions";
import { App } from "../../popup/components/App";
import { loaded } from "../../popup/state";
import "../../popup/styles/theme.css";
import "../../popup/styles/controls.css";
import "../../popup/styles/views.css";

browser.runtime.onMessage.addListener(handlePushedMessage);

const root = document.getElementById("app");
if (root !== null) {
  render(<App />, root);
}
loadTabState().catch((e: unknown) => {
  loaded.value = true;
  fail(e);
});
