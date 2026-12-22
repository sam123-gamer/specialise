import { go } from "../state.ts";

/** The task box listens for this to take a project chosen elsewhere. */
export const PICK_FOLDER = "specialise:folder";

/** Opens the dashboard and puts the keyboard in its task box, once the box is drawn. */
export function newTask(folder?: string): void {
  go("/");
  let tries = 20;
  const look = () => {
    const box = document.getElementById("task");
    if (box) {
      if (folder !== undefined) dispatchEvent(new CustomEvent(PICK_FOLDER, { detail: folder }));
      box.focus({ preventScroll: true });
      box.scrollIntoView({ block: "nearest" });
    } else if ((tries -= 1) > 0) setTimeout(look, 50);
  };
  setTimeout(look);
}
