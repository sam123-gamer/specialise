import { useEffect, useId, useRef, useState } from "react";
import type { Chat } from "../../shared/types.ts";
import { asks } from "./approvals.tsx";
import { startCursor } from "./cursor.ts";
import { Icon, type IconName } from "./icons.tsx";
import { startReveal } from "./motion.ts";
import { Button, chatStatus, Choice, Dialog, folderName, Lamp, Link, Skeleton, Switch } from "./parts.tsx";
import { Handoffs } from "./pages/Handoffs.tsx";
import { Account } from "./pages/Account.tsx";
import { Device } from "./pages/Device.tsx";
import { Workbench } from "./pages/Workbench.tsx";
import { Tools } from "./pages/Tools.tsx";
import { Memory, FirstRun } from "./pages/Memory.tsx";
import { ChatPage } from "./pages/Chat.tsx";
import { Connections } from "./pages/Connections.tsx";
import { Control, NeedsYou } from "./pages/Control.tsx";
import { DeployFlow } from "./pages/DeployFlow.tsx";
import { Deploys } from "./pages/Deploys.tsx";
import { Domains } from "./pages/Domains.tsx";
import { History } from "./pages/History.tsx";
import { Rules } from "./pages/Rules.tsx";
import { setPrefs, usePrefs } from "./prefs.ts";
import { dismissToast, useApp, usePath } from "./state.ts";
import { TopBar } from "./TopBar.tsx";
import { newTask } from "./features/actions.ts";
import { NoticeCentre } from "./features/Notices.tsx";
import { CommandPalette } from "./features/Palette.tsx";
import { ShortcutsDialog, useShortcuts } from "./features/Shortcuts.tsx";
import { ProjectForm } from "./pickers.tsx";

/** Every page. The last two sit under "More" in the sidebar. */
export const PLACES: readonly { path: string; name: string; icon: IconName; more?: true }[] = [
  { path: "", name: "Dashboard", icon: "dashboard" },
  { path: "needs-you", name: "Needs you", icon: "bell" },
  { path: "workbench", name: "Workbench", icon: "folder" },
  { path: "memory", name: "Shared memory", icon: "stack" },
  { path: "tools", name: "Tools", icon: "bolt" },
  { path: "deploys", name: "Deploys", icon: "deploy" },
  { path: "domains", name: "Domains", icon: "globe" },
  { path: "connections", name: "Connections", icon: "plug" },
  { path: "handoffs", name: "Handoffs", icon: "handoff" },
  { path: "device", name: "Device", icon: "gear", more: true },
  { path: "account", name: "Account", icon: "agent", more: true },
  { path: "rules", name: "Rules", icon: "shield", more: true },
  { path: "history", name: "History", icon: "clock", more: true },
];

export function App() {
  const { connection, chats, approvals, toast } = useApp();
  const { pointer } = usePrefs();
  const [page = "", id] = usePath();
  const main = useRef<HTMLElement>(null);
  const [finding, setFinding] = useState(false);
  const [helping, setHelping] = useState(false);
  const [adding, setAdding] = useState(false);
  useShortcuts({ onSearch: () => setFinding(true), onHelp: () => setHelping(true) });
  const chat = page === "chats" ? chats.find((one) => one.id === id) : undefined;
  const title = page === "chats" ? chat?.title ?? "Chat" : page === "deploy" ? "Deploy" : PLACES.find(({ path }) => path === page)?.name ?? "Not found";
  const open = connection !== "signed-out";
  const newest = approvals.at(-1);

  useEffect(() => {
    document.title = `${approvals.length > 0 ? `(${approvals.length}) ` : ""}${title}, SPECIALISE`;
  }, [title, approvals.length]);
  // On a phone the places sit in a row that scrolls sideways.
  // The braces matter: some browsers return a promise here, which React would try to run as a cleanup.
  useEffect(() => {
    void document.querySelector(".places [aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [page, open]);
  useEffect(() => (pointer ? startCursor() : undefined), [pointer]);
  useEffect(() => (main.current ? startReveal(main.current) : undefined), [page, id, open]);
  // Command K opens search from anywhere, unless another dialog has the keyboard.
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === "k" && (event.metaKey || event.ctrlKey) && !event.altKey && !document.querySelector("dialog[open]")) {
        event.preventDefault();
        setFinding(true);
      }
    };
    addEventListener("keydown", press);
    return () => removeEventListener("keydown", press);
  }, []);

  if (!open) {
    return (
      <main className="shut">
        <Mark />
        <h1>Open SPECIALISE again</h1>
        <p>Open the SPECIALISE app again, or run <code>specialise</code> in a terminal. If it's already running, stop it first (Ctrl+C), then start it again to get a new private link.</p>
      </main>
    );
  }
  // The page `spc deploy` opens stands alone, without the sidebar.
  if (page === "deploy" && id) {
    return (
      <main className="deploy-flow-shell">
        {connection === "lost" && <p className="lost" role="status">Lost touch with SPECIALISE. Trying again. If it was closed, run `spc deploy` again.</p>}
        {connection === "starting" ? <p className="loading page" role="status">Starting</p> : <DeployFlow key={id} id={id} />}
        <div className="toasts" aria-live="polite">
          {toast && <div className={`toast ${toast.bad ? "bad" : ""}`}><p>{toast.text}</p><Button kind="quiet" onClick={dismissToast}>Dismiss</Button></div>}
        </div>
      </main>
    );
  }
  return (
    <div className="app">
      <a className="skip" href="#main">Skip to content</a>
      <Sidebar page={page} id={id} onSearch={() => setFinding(true)} />
      <div className="view">
        <TopBar title={title} folder={chat ? folderName(chat.folder) : undefined} />
        <main id="main" tabIndex={-1} ref={main} aria-label={title}>
          {connection === "lost" && <p className="lost" role="status">Lost touch with SPECIALISE. Trying again. If it was closed, start it from the terminal and open the new link.</p>}
          {connection === "starting" ? <div className="page"><Skeleton page label="Starting" /></div>
            : page === "" ? <Control />
            : page === "needs-you" ? <NeedsYou />
            : page === "chats" && id ? <ChatPage key={id} id={id} />
            : page === "workbench" ? <Workbench />
            : page === "memory" ? <Memory />
            : page === "tools" ? <Tools />
            : page === "connections" ? <Connections />
            : page === "domains" ? <Domains zoneId={id} />
            : page === "deploys" ? <Deploys projectId={id} />
            : page === "handoffs" ? <Handoffs />
            : page === "device" ? <Device />
            : page === "account" ? <Account />
            : page === "rules" ? <Rules />
            : page === "history" ? <History key={location.search} />
            : <div className="page"><h1>There's no page here</h1><p><Link to="/">Go to the dashboard</Link></p></div>}
        </main>
      </div>
      {connection === "open" && <FirstRun />}
      {finding && <CommandPalette onClose={() => setFinding(false)} onOpenProject={() => setAdding(true)} onShortcuts={() => setHelping(true)} />}
      {helping && <ShortcutsDialog onClose={() => setHelping(false)} />}
      {adding && <Dialog title="Open a project" onClose={() => setAdding(false)}><ProjectForm onDone={(path) => { setAdding(false); setTimeout(() => newTask(path)); }} /></Dialog>}
      <p className="unseen" role="status">{newest && `A question is waiting: ${asks(newest.proposal)}`}</p>
      <div className="toasts" aria-live="polite">
        {toast && <div className={`toast ${toast.bad ? "bad" : ""}`}><p>{toast.text}</p><Button kind="quiet" onClick={dismissToast}>Dismiss</Button></div>}
      </div>
    </div>
  );
}

const MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);

function Sidebar({ page, id, onSearch }: { page: string; id: string | undefined; onSearch(): void }) {
  const { approvals, chats, projects } = useApp();
  const { theme, pointer, keys, narrow } = usePrefs();
  const base = useId();
  const inMore = PLACES.some(({ path, more }) => more && path === page);
  const [more, setMore] = useState(inMore);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => { if (inMore) setMore(true); }, [inMore]);
  // The Settings popover: Escape closes it and hands focus back, and so does tabbing out of it.
  const settingsButton = useRef<HTMLButtonElement>(null);
  const settingsMenu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const menu = settingsMenu.current;
    if (!menu) return;
    const shut = () => { if (menu.matches(":popover-open")) menu.hidePopover(); };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !menu.matches(":popover-open")) return;
      event.preventDefault();
      shut();
      settingsButton.current?.focus();
    };
    const out = (event: FocusEvent) => {
      const to = event.relatedTarget;
      if (to instanceof Node && !menu.contains(to) && to !== settingsButton.current) shut();
    };
    document.addEventListener("keydown", key);
    menu.addEventListener("focusout", out);
    return () => { document.removeEventListener("keydown", key); menu.removeEventListener("focusout", out); };
  }, []);

  // Chats under their project folder, the folder with the newest chat first.
  const groups = new Map<string, Chat[]>();
  for (const chat of chats.slice(0, 60)) groups.set(chat.folder, [...groups.get(chat.folder) ?? [], chat]);
  const fold = (folder: string) => setFolded((old) => {
    const next = new Set(old);
    if (!next.delete(folder)) next.add(folder);
    return next;
  });
  const place = ({ path, name, icon }: (typeof PLACES)[number]) => (
    <li key={path}>
      <Link to={`/${path}`} aria-current={page === path ? "page" : undefined} title={narrow ? name : undefined}>
        <Icon name={icon} /><span className="place-name">{name}</span>
        {path === "needs-you" && approvals.length > 0 && <b className="count">{approvals.length}<span className="unseen"> waiting</span></b>}
      </Link>
    </li>
  );
  return (
    <div className="rail" data-narrow={narrow || undefined}>
      <div className="rail-top">
        <Link to="/" className="brand" aria-label="Specialise, dashboard"><Mark /><span className="brand-name">Specialise</span></Link>
        <button type="button" className="round fold" aria-label={narrow ? "Expand sidebar" : "Collapse sidebar"} title={narrow ? "Expand sidebar" : "Collapse sidebar"}
          onClick={() => setPrefs({ narrow: !narrow })}><Icon name="sidebar" /></button>
      </div>
      <nav aria-label="Main">
        <ul className="places">
          <li><button type="button" onClick={() => newTask()} title={narrow ? "New task" : undefined}><Icon name="compose" /><span className="place-name">New task</span></button></li>
          <li>
            <button type="button" aria-haspopup="dialog" onClick={onSearch} title={narrow ? "Search" : undefined}>
              <Icon name="search" /><span className="place-name">Search</span><kbd aria-hidden="true">{MAC ? "\u2318K" : "Ctrl K"}</kbd>
            </button>
          </li>
          {PLACES.filter((one) => !one.more).map(place)}
          <li className="more-places">
            <button type="button" aria-expanded={more} aria-controls={`${base}-more`} onClick={() => setMore(!more)} title={narrow ? "More" : undefined}>
              <Icon name="more" /><span className="place-name">More</span><Icon name="chevron" />
            </button>
            <ul id={`${base}-more`} className="more-list" data-open={more || undefined}>{PLACES.filter((one) => one.more).map(place)}</ul>
          </li>
        </ul>
      </nav>
      {groups.size > 0 && (
        <nav className="recent" aria-label="Chats">
          {[...groups].map(([folder, list], n) => {
            const shut = folded.has(folder);
            return (
              <section key={folder} className="group">
                <h2>
                  <button type="button" aria-expanded={!shut} aria-controls={`${base}-g${n}`} title={folder} onClick={() => fold(folder)}>
                    <span>{projects.find(({ path }) => path === folder)?.name ?? folderName(folder)}</span><Icon name="chevron" />
                  </button>
                </h2>
                <ul id={`${base}-g${n}`} hidden={shut}>
                  {list.map((chat) => {
                    const { tone, text } = chatStatus(chat);
                    return (
                      <li key={chat.id}>
                        <Link to={`/chats/${chat.id}`} title={chat.title} aria-current={page === "chats" && id === chat.id ? "page" : undefined}>
                          <span className="chat-title">{chat.title}</span>
                          {(tone === "work" || tone === "ask" || tone === "bad") && <Lamp tone={tone} />}
                          <span className="unseen">, {text}</span>
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </nav>
      )}
      <div className="rail-foot">
        <NoticeCentre place="rail" />
        <button type="button" ref={settingsButton} popoverTarget={`${base}-menu`} title={narrow ? "Settings" : undefined}><Icon name="gear" /><span className="place-name">Settings</span></button>
      </div>
      <div id={`${base}-menu`} ref={settingsMenu} popover="auto" className="menu" role="group" aria-labelledby={`${base}-menu-title`}>
        <h2 id={`${base}-menu-title`}>Settings</h2>
        <div className="line"><span>Theme</span><Choice label="Theme" value={theme} options={[["light", "Light"], ["dark", "Dark"], ["system", "System"]]} onChange={(next) => setPrefs({ theme: next })} /></div>
        <div className="line"><span>Single-key shortcuts<small>Press ? to see them</small></span><Switch label="Single-key shortcuts" on={keys} onChange={(on) => setPrefs({ keys: on })} /></div>
        <div className="line"><span>Adaptive pointer<small>Shapes itself to what's under it</small></span><Switch label="Adaptive pointer" on={pointer} onChange={(on) => setPrefs({ pointer: on })} /></div>
      </div>
    </div>
  );
}

/** The brand mark: the website's plus in a blue gradient disc. */
const Mark = () => <span className="mark" aria-hidden="true"><svg viewBox="0 0 32 32"><path d="M9 16h14M16 9v14" /></svg></span>;
