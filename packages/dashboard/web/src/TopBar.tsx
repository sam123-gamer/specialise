import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { PLACES } from "./App.tsx";
import { Icon, type IconName } from "./icons.tsx";
import { chatStatus, Choice, folderName, Link, Switch } from "./parts.tsx";
import { setPrefs, usePrefs } from "./prefs.ts";
import { go, useApp } from "./state.ts";

export function TopBar({ title, inChat }: { title: string; inChat: boolean }) {
  const { approvals } = useApp();
  const { theme, pointer } = usePrefs();
  const menu = useId();
  return (
    <div className="bar">
      <nav aria-label="Where you are"><ol className="crumbs"><li>{inChat ? "Chats" : "Pages"}</li><li aria-current="page">{title}</li></ol></nav>
      <Search />
      <button type="button" className="round" aria-label="Appearance" popoverTarget={menu}><Icon name="gear" /></button>
      <Link to="/needs-you" className="round">
        <Icon name="bell" /><span className="unseen">Needs you, {approvals.length} waiting</span>
        {approvals.length > 0 && <b className="count" aria-hidden="true">{approvals.length}</b>}
      </Link>
      <div id={menu} popover="auto" className="menu">
        <h2>Appearance</h2>
        <Choice label="Theme" value={theme} options={[["light", "Light"], ["dark", "Dark"], ["system", "System"]]} onChange={(next) => setPrefs({ theme: next })} />
        <div className="line"><span>Adaptive pointer<small>Shapes itself to what's under it</small></span><Switch label="Adaptive pointer" on={pointer} onChange={(on) => setPrefs({ pointer: on })} /></div>
      </div>
    </div>
  );
}

interface Found { to: string; name: string; note: string; icon: IconName }

/** Finds pages and chats. Command K starts it. */
function Search() {
  const { chats } = useApp();
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const box = useRef<HTMLInputElement>(null);
  const list = useId();
  const word = text.trim().toLowerCase();
  const found: Found[] = word === "" ? [] : [
    ...PLACES.filter(({ name }) => name.toLowerCase().includes(word)).map(({ path, name, icon }) => ({ to: `/${path}`, name, note: "Page", icon })),
    ...chats.filter(({ title, folder }) => `${title} ${folderName(folder)}`.toLowerCase().includes(word)).slice(0, 8)
      .map((chat) => ({ to: `/chats/${chat.id}`, name: chat.title, note: chatStatus(chat).text, icon: "chat" as const })),
  ];
  const shown = open && word !== "";

  useEffect(() => {
    const press = (event: globalThis.KeyboardEvent) => {
      if (event.key === "k" && (event.metaKey || event.ctrlKey) && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        box.current?.focus();
      }
    };
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  }, []);

  useEffect(() => {
    void document.getElementById(`${list}-${at}`)?.scrollIntoView({ block: "nearest" });
  }, [at, list]);

  const pick = (to: string) => {
    setText("");
    setOpen(false);
    box.current?.blur();
    go(to);
  };
  const press = (event: KeyboardEvent) => {
    if (event.key === "Escape") { setOpen(false); box.current?.blur(); }
    if (!shown || found.length === 0) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setAt((at + (event.key === "ArrowDown" ? 1 : found.length - 1)) % found.length);
    } else if (event.key === "Enter") pick((found[at] ?? found[0] as Found).to);
  };
  return (
    <div className="find" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
      <Icon name="search" />
      <input ref={box} type="search" role="combobox" aria-label="Search pages and chats" aria-expanded={shown && found.length > 0} aria-controls={list} aria-autocomplete="list"
        aria-activedescendant={shown && found.length > 0 ? `${list}-${at}` : undefined} placeholder="Search" value={text} autoComplete="off"
        onFocus={() => setOpen(true)} onChange={(event) => { setText(event.target.value); setAt(0); setOpen(true); }} onKeyDown={press} />
      {shown && (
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
      )}
    </div>
  );
}
