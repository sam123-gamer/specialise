import { useEffect, useRef } from "react";
import { asks } from "./approvals.tsx";
import { startCursor } from "./cursor.ts";
import { Icon, type IconName } from "./icons.tsx";
import { startReveal } from "./motion.ts";
import { Button, chatStatus, folderName, Lamp, Link } from "./parts.tsx";
import { ChatPage } from "./pages/Chat.tsx";
import { Connections } from "./pages/Connections.tsx";
import { Control, NeedsYou } from "./pages/Control.tsx";
import { Deploys } from "./pages/Deploys.tsx";
import { Domains } from "./pages/Domains.tsx";
import { History } from "./pages/History.tsx";
import { Rules } from "./pages/Rules.tsx";
import { usePrefs } from "./prefs.ts";
import { dismissToast, useApp, usePath } from "./state.ts";
import { TopBar } from "./TopBar.tsx";

export const PLACES: readonly { path: string; name: string; icon: IconName; group: "work" | "setup" }[] = [
  { path: "", name: "Dashboard", icon: "dashboard", group: "work" },
  { path: "needs-you", name: "Needs you", icon: "bell", group: "work" },
  { path: "deploys", name: "Deploys", icon: "deploy", group: "work" },
  { path: "domains", name: "Domains", icon: "globe", group: "work" },
  { path: "connections", name: "Connections", icon: "plug", group: "setup" },
  { path: "rules", name: "Rules", icon: "shield", group: "setup" },
  { path: "history", name: "History", icon: "clock", group: "setup" },
];

export function App() {
  const { connection, chats, approvals, toast } = useApp();
  const { pointer } = usePrefs();
  const [page = "", id] = usePath();
  const main = useRef<HTMLElement>(null);
  const title = page === "chats" ? chats.find((chat) => chat.id === id)?.title ?? "Chat" : PLACES.find(({ path }) => path === page)?.name ?? "Not found";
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

  if (!open) {
    return (
      <main className="shut">
        <Mark />
        <h1>Open SPECIALISE from the terminal</h1>
        <p>Each time it starts, it makes a new private link. Run this in the project, then open the link it shows.</p>
        <pre className="command">npm run dashboard</pre>
      </main>
    );
  }
  const places = (group: "work" | "setup") => (
    <ul className="places">
      {PLACES.filter((place) => place.group === group).map(({ path, name, icon }) => (
        <li key={path}>
          <Link to={`/${path}`} aria-current={page === path ? "page" : undefined}>
            <Icon name={icon} /><span className="place-name">{name}</span>
            {path === "needs-you" && approvals.length > 0 && <b className="count">{approvals.length}<span className="unseen"> waiting</span></b>}
          </Link>
        </li>
      ))}
    </ul>
  );
  return (
    <div className="app">
      <a className="skip" href="#main">Skip to content</a>
      <div className="rail">
        <Link to="/" className="brand"><Mark />Specialise</Link>
        <nav aria-label="Main">
          {places("work")}
          <h2>Set up</h2>
          {places("setup")}
        </nav>
        {chats.length > 0 && (
          <nav className="recent" aria-label="Chats">
            <h2>Chats</h2>
            <ul>
              {chats.slice(0, 40).map((chat) => {
                const { tone, text } = chatStatus(chat);
                return (
                  <li key={chat.id}>
                    <Link to={`/chats/${chat.id}`} aria-current={page === "chats" && id === chat.id ? "page" : undefined}>
                      <Lamp tone={tone} /><span><span className="chat-title">{chat.title}</span><small>{folderName(chat.folder)}<span className="unseen">, {text}</span></small></span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
        )}
      </div>
      <div className="view">
        <TopBar title={title} inChat={page === "chats"} />
        <main id="main" tabIndex={-1} ref={main} aria-label={title}>
          {connection === "lost" && <p className="lost" role="status">Lost touch with SPECIALISE. Trying again. If it was closed, start it from the terminal and open the new link.</p>}
          {connection === "starting" ? <p className="loading page" role="status">Starting</p>
            : page === "" ? <Control />
            : page === "needs-you" ? <NeedsYou />
            : page === "chats" && id ? <ChatPage key={id} id={id} />
            : page === "connections" ? <Connections />
            : page === "domains" ? <Domains zoneId={id} />
            : page === "deploys" ? <Deploys projectId={id} />
            : page === "rules" ? <Rules />
            : page === "history" ? <History key={location.search} />
            : <div className="page"><h1>There's no page here</h1><p><Link to="/">Go to the dashboard</Link></p></div>}
        </main>
      </div>
      <p className="unseen" role="status">{newest && `A question is waiting: ${asks(newest.proposal)}`}</p>
      <div className="toasts" aria-live="polite">
        {toast && <div className={`toast ${toast.bad ? "bad" : ""}`}><p>{toast.text}</p><Button kind="quiet" onClick={dismissToast}>Dismiss</Button></div>}
      </div>
    </div>
  );
}

const Mark = () => <svg className="mark" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="15" /><path d="M8 16h16M16 8v16" /></svg>;
