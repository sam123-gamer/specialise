import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { PLACES } from "../App.tsx";
import { signOut } from "../auth/session.ts";
import { call } from "../api.ts";
import { Icon, type IconName } from "../icons.tsx";
import { chatStatus, Dialog, folderName } from "../parts.tsx";
import { setPrefs, usePrefs } from "../prefs.ts";
import { attempt, go, useApp } from "../state.ts";
import { newTask } from "./actions.ts";
import { rank } from "./search.ts";

interface Found { id: string; name: string; note: string; icon: IconName; words?: string; run(): void }

/** Finds pages, chats, projects and things to do. The sidebar's Search and Command K open it. */
export function CommandPalette({ onClose, onOpenProject, onShortcuts }: { onClose(): void; onOpenProject(): void; onShortcuts(): void }) {
  const { chats, projects } = useApp();
  const { theme, narrow } = usePrefs();
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const list = useId();
  const word = text.trim();

  const act = (id: string, name: string, icon: IconName, run: () => void, words = ""): Found => ({ id: `do-${id}`, name, note: "Action", icon, words, run });
  const actions: Found[] = [
    act("task", "Start a task", "compose", newTask, "new agent run"),
    act("open", "Open a project folder", "folder", onOpenProject, "add directory"),
    ...(["light", "dark", "system"] as const).filter((next) => next !== theme)
      .map((next) => act(`theme-${next}`, `Switch to ${next} theme`, "gear", () => setPrefs({ theme: next }), "appearance colour mode")),
    ...(chats.some(({ status }) => status === "running") ? [act("stop", "Stop every agent", "close", () => void attempt(() => call("stopAll"), "Stopped every agent"), "cancel all")] : []),
    act("sidebar", narrow ? "Expand sidebar" : "Collapse sidebar", "sidebar", () => setPrefs({ narrow: !narrow })),
    act("keys", "Keyboard shortcuts", "bolt", onShortcuts, "help keys"),
    act("out", "Sign out", "arrowUp", () => void signOut(), "log out leave"),
  ];
  const pages: Found[] = PLACES.map(({ path, name, icon }) => ({ id: `page-${path}`, name, note: "Page", icon, run: () => go(`/${path}`) }));
  const talks: Found[] = [...chats].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((chat) => ({
    id: `chat-${chat.id}`, name: chat.title, note: `${folderName(chat.folder)}, ${chatStatus(chat).text.toLowerCase()}`, icon: "chat", run: () => go(`/chats/${chat.id}`),
  }));
  const folders: Found[] = projects.map(({ path, name }) => ({
    id: `project-${path}`, name, note: "Project", icon: "folder", words: path, run: () => newTask(path),
  }));
  // With nothing typed, it offers the latest chats, what you can do, then every page.
  const found = word === ""
    ? [...talks.slice(0, 5), ...actions, ...pages]
    : rank(word, [...actions, ...pages, ...talks, ...folders], ({ name, note, words = "" }) => `${name} ${note === "Action" || note === "Page" ? "" : note} ${words}`).slice(0, 12);

  useEffect(() => {
    void document.getElementById(`${list}-${at}`)?.scrollIntoView({ block: "nearest" });
  }, [at, list]);

  // Close first, so the dialog hands the keyboard back before what was picked takes it.
  const pick = (run: () => void) => {
    onClose();
    setTimeout(run);
  };
  const press = (event: KeyboardEvent) => {
    if (found.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setAt((at + (event.key === "ArrowDown" ? 1 : found.length - 1)) % found.length);
    } else if ((event.key === "Home" || event.key === "End") && word === "") {
      event.preventDefault();
      setAt(event.key === "Home" ? 0 : found.length - 1);
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      const one = found[at] ?? found[0];
      if (one) pick(one.run);
    }
  };
  return (
    <Dialog title="Search" onClose={onClose} className="palette">
      <div className="find">
        <Icon name="search" />
        <input type="search" role="combobox" aria-label="Search pages, chats, projects and actions" aria-expanded={found.length > 0} aria-controls={list} aria-autocomplete="list"
          aria-activedescendant={found.length > 0 ? `${list}-${at}` : undefined} placeholder="Search or type a command" value={text} autoComplete="off" data-first
          onChange={(event) => { setText(event.target.value); setAt(0); }} onKeyDown={press} />
      </div>
      <div className="found">
        <p role="status" className={found.length > 0 ? "unseen" : ""}>{found.length === 0 ? "Nothing matches." : `${found.length} found`}</p>
        {found.length === 0 && <button type="button" className="text-button" onClick={() => pick(() => go(`/history?q=${encodeURIComponent(word)}`))}>Search history instead</button>}
        {found.length > 0 && (
          <div id={list} role="listbox" aria-label="Results">
            {found.map((one, i) => (
              <div key={one.id} id={`${list}-${i}`} role="option" aria-selected={i === at} className="option" onMouseMove={() => setAt(i)} onClick={() => pick(one.run)}>
                <Icon name={one.icon} /><span>{one.name}</span><small>{one.note}</small>
              </div>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}
