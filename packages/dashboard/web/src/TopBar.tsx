import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { PLACES } from "./App.tsx";
import { Icon, type IconName } from "./icons.tsx";
import { chatStatus, Dialog, folderName, Link } from "./parts.tsx";
import { go, useApp } from "./state.ts";

/** The slim bar over the work area: where you are, and the questions waiting. */
export function TopBar({ title, folder }: { title: string; folder: string | undefined }) {
  const { approvals } = useApp();
  return (
    <div className="bar">
      <nav aria-label="Where you are">
        <ol className="crumbs">
          {folder !== undefined && <li>{folder}</li>}
          <li aria-current="page">{title}</li>
        </ol>
      </nav>
      <Link to="/needs-you" className="round bell" title="Needs you">
        <Icon name="bell" /><span className="unseen">Needs you, {approvals.length} waiting</span>
        {approvals.length > 0 && <b className="count" aria-hidden="true">{approvals.length}</b>}
      </Link>
    </div>
  );
}

interface Found { to: string; name: string; note: string; icon: IconName }

/** Finds pages and chats. The sidebar's Search and Command K open it. */
export function SearchPalette({ onClose }: { onClose(): void }) {
  const { chats } = useApp();
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const list = useId();
  const word = text.trim().toLowerCase();
  // With nothing typed, it offers every page and the latest chats.
  const found: Found[] = [
    ...PLACES.filter(({ name }) => name.toLowerCase().includes(word)).map(({ path, name, icon }) => ({ to: `/${path}`, name, note: "Page", icon })),
    ...chats.filter(({ title, folder }) => `${title} ${folderName(folder)}`.toLowerCase().includes(word)).slice(0, word === "" ? 6 : 8)
      .map((chat) => ({ to: `/chats/${chat.id}`, name: chat.title, note: `${folderName(chat.folder)}, ${chatStatus(chat).text.toLowerCase()}`, icon: "chat" as const })),
  ];

  useEffect(() => {
    void document.getElementById(`${list}-${at}`)?.scrollIntoView({ block: "nearest" });
  }, [at, list]);

  // Close first, so the dialog hands the keyboard back before the new page takes it.
  const pick = (to: string) => {
    onClose();
    setTimeout(() => go(to));
  };
  const press = (event: KeyboardEvent) => {
    if (found.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setAt((at + (event.key === "ArrowDown" ? 1 : found.length - 1)) % found.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick((found[at] ?? found[0] as Found).to);
    }
  };
  return (
    <Dialog title="Search" onClose={onClose} className="palette">
      <div className="find">
        <Icon name="search" />
        <input type="search" role="combobox" aria-label="Search pages and chats" aria-expanded={found.length > 0} aria-controls={list} aria-autocomplete="list"
          aria-activedescendant={found.length > 0 ? `${list}-${at}` : undefined} placeholder="Search pages and chats" value={text} autoComplete="off" data-first
          onChange={(event) => { setText(event.target.value); setAt(0); }} onKeyDown={press} />
      </div>
      <div className="found">
        <p role="status" className={found.length > 0 ? "unseen" : ""}>{found.length === 0 ? "No page or chat matches." : `${found.length} found`}</p>
        {found.length === 0 && <button type="button" className="text-button" onClick={() => pick(`/history?q=${encodeURIComponent(text.trim())}`)}>Search history instead</button>}
        {found.length > 0 && (
          <div id={list} role="listbox" aria-label="Results">
            {found.map(({ to, name, note, icon }, i) => (
              <a key={to} id={`${list}-${i}`} role="option" aria-selected={i === at} href={to} tabIndex={-1} onMouseMove={() => setAt(i)}
                onClick={(event) => { event.preventDefault(); pick(to); }}><Icon name={icon} /><span>{name}</span><small>{note}</small></a>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}
