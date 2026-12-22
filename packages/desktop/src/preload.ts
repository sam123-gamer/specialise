/**
 * Runs before the page, sandboxed and isolated from it. It gives the page nothing to call:
 * it only marks the document as the Mac app and passes on two things from the menus.
 */
import { ipcRenderer } from "electron";
import { isPlace } from "./guard.ts";

let fullscreen = false;
const mark = (root: HTMLElement) => {
  root.dataset.desktop = "mac";
  if (fullscreen) root.dataset.fullscreen = "";
  else delete root.dataset.fullscreen;
};

// The preload can run before the <html> element exists; mark it as soon as it does, before the first paint.
if (document.documentElement) mark(document.documentElement);
else {
  const watch = new MutationObserver(() => {
    if (!document.documentElement) return;
    watch.disconnect();
    mark(document.documentElement);
  });
  watch.observe(document, { childList: true });
}

ipcRenderer.on("fullscreen", (_event, on: unknown) => {
  fullscreen = on === true;
  if (document.documentElement) mark(document.documentElement);
});

// The page follows the address bar, so a menu choice is a step in its history like a click on a link.
ipcRenderer.on("go", (_event, place: unknown) => {
  if (!isPlace(place) || location.pathname === place) return;
  history.pushState(null, "", place);
  dispatchEvent(new PopStateEvent("popstate"));
});
