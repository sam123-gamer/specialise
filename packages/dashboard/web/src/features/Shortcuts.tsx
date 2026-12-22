import { useEffect, useRef } from "react";
import { Dialog, Switch } from "../parts.tsx";
import { setPrefs, usePrefs } from "../prefs.ts";
import { go } from "../state.ts";
import { newTask } from "./actions.ts";
import { JUMPS, press } from "./keys.ts";

const MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);
/** Keys typed here are words, not commands. */
const TYPING = "input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=combobox]";
const WAIT_MS = 1500;

/** Listens for the single-key shortcuts, unless they're turned off. */
export function useShortcuts({ onSearch, onHelp }: { onSearch(): void; onHelp(): void }): void {
  const { keys } = usePrefs();
  const calls = useRef({ onSearch, onHelp });
  calls.current = { onSearch, onHelp };
  useEffect(() => {
    if (!keys) return;
    let after = false, timer = 0;
    const down = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.key === "Shift") return;
      if ((event.target as Element).closest?.(TYPING) || document.querySelector("dialog[open], [popover]:popover-open")) return void (after = false);
      const next = press(after, event.key);
      after = next.after;
      clearTimeout(timer);
      if (after) timer = window.setTimeout(() => { after = false; }, WAIT_MS);
      const { command } = next;
      if (!command) return;
      event.preventDefault();
      if (command.run === "go") go(command.path);
      else if (command.run === "task") newTask();
      else if (command.run === "search") calls.current.onSearch();
      else calls.current.onHelp();
    };
    addEventListener("keydown", down);
    return () => {
      clearTimeout(timer);
      removeEventListener("keydown", down);
    };
  }, [keys]);
}

export function ShortcutsDialog({ onClose }: { onClose(): void }) {
  const { keys } = usePrefs();
  const row = (name: string, ...pressed: string[]) => (
    <div key={name} className="key-row"><dt>{name}</dt><dd>{pressed.map((one, i) => <kbd key={i}>{one}</kbd>)}</dd></div>
  );
  return (
    <Dialog title="Keyboard shortcuts" onClose={onClose} className="shortcuts">
      <div className="line"><span>Single-key shortcuts</span><Switch label="Single-key shortcuts" on={keys} onChange={(on) => setPrefs({ keys: on })} /></div>
      <h3>Anywhere</h3>
      <dl>
        {row("Search and commands", MAC ? "\u2318" : "Ctrl", "K")}
        {row("Search", "/")}
        {row("New task", "n")}
        {row("This list", "?")}
        {row("Close", "Esc")}
      </dl>
      <h3>Go to a page: press g, then</h3>
      <dl className="jumps">{JUMPS.map(([letter, , name]) => row(name, "g", letter))}</dl>
    </Dialog>
  );
}
