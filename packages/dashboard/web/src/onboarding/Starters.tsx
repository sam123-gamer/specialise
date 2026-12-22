/** First tasks to try, picked for the open project. Choosing one fills the task box; starting it stays with the person. */
import { PICK_FOLDER } from "../features/actions.ts";
import { useApp, useQuery } from "../state.ts";

export function Starters() {
  const { projects } = useApp();
  // Asked again when the list of projects changes.
  const { data } = useQuery(projects.length > 0 ? "starterTasks" : null, {});
  if (!data) return null;
  return (
    <div className="starters">
      <h3 id="starters-title">Try a first task in {data.name}</h3>
      <ul aria-labelledby="starters-title">
        {data.tasks.map(({ title, prompt }) => <li key={title}><button type="button" onClick={() => fill(data.folder, prompt)}>{title}</button></li>)}
      </ul>
    </div>
  );
}

/** The task box is the dashboard's own, so it's filled the way typing would fill it. */
function fill(folder: string, text: string): void {
  const box = document.getElementById("task");
  if (!(box instanceof HTMLTextAreaElement)) return;
  dispatchEvent(new CustomEvent(PICK_FOLDER, { detail: folder }));
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(box, text);
  box.dispatchEvent(new Event("input", { bubbles: true }));
  box.scrollIntoView({ block: "nearest" });
  // Start is only usable once the box has redrawn. If something is still missing, stay in the box, where it says what.
  setTimeout(() => {
    const start = box.closest(".new-task")?.querySelector<HTMLButtonElement>(".task-options button.solid");
    (start && !start.disabled ? start : box).focus({ preventScroll: true });
  }, 50);
}
