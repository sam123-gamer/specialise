import { useEffect } from "react";
import { Button, chatStatus, folderName, Lamp, Link } from "./parts.tsx";
import { ChatPage } from "./pages/Chat.tsx";
import { Connections } from "./pages/Connections.tsx";
import { Control, NeedsYou } from "./pages/Control.tsx";
import { Deploys } from "./pages/Deploys.tsx";
import { Domains } from "./pages/Domains.tsx";
import { History } from "./pages/History.tsx";
import { Rules } from "./pages/Rules.tsx";
import { dismissToast, useApp, usePath } from "./state.ts";

const PAGES = [
  ["", "Control"], ["needs-you", "Needs you"], ["deploys", "Deploys"], ["domains", "Domains"],
  ["connections", "Connections"], ["rules", "Rules"], ["history", "History"],
] as const;

export function App() {
  const { connection, chats, approvals, toast } = useApp();
  const [page = "", id] = usePath();
  const title = page === "chats" ? chats.find((chat) => chat.id === id)?.title : PAGES.find(([path]) => path === page)?.[1];
  useEffect(() => {
    document.title = `${approvals.length > 0 ? `(${approvals.length}) ` : ""}${title ?? "Not found"}, SPECIALISE`;
  }, [title, approvals.length]);

  if (connection === "signed-out") {
    return (
      <main className="shut">
        <Mark />
        <h1>Open SPECIALISE from the terminal</h1>
        <p>Each time it starts, it makes a new private link. Run this in the project, then open the link it shows.</p>
        <pre>npm run dashboard</pre>
      </main>
    );
  }
  return (
    <div className="app">
      <a className="skip" href="#main">Skip to content</a>
      <nav className="rail" aria-label="Main">
        <Link to="/" className="brand"><Mark />Specialise</Link>
        <ul className="places">
          {PAGES.map(([path, name]) => (
            <li key={path}>
              <Link to={`/${path}`} aria-current={page === path ? "page" : undefined}>
                {name}{path === "needs-you" && approvals.length > 0 && <b className="count">{approvals.length}<span className="unseen"> waiting</span></b>}
              </Link>
            </li>
          ))}
        </ul>
        {chats.length > 0 && (
          <div className="recent">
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
          </div>
        )}
      </nav>
      <main id="main" tabIndex={-1}>
        {connection === "lost" && <p className="lost" role="status">Lost touch with SPECIALISE. Trying again. If it was closed, start it from the terminal and open the new link.</p>}
        {connection === "starting" ? <p className="loading page" role="status">Starting</p>
          : page === "" ? <Control />
          : page === "needs-you" ? <NeedsYou />
          : page === "chats" && id ? <ChatPage key={id} id={id} />
          : page === "connections" ? <Connections />
          : page === "domains" ? <Domains zoneId={id} />
          : page === "deploys" ? <Deploys projectId={id} />
          : page === "rules" ? <Rules />
          : page === "history" ? <History />
          : <div className="page"><h1>There's no page here</h1><p><Link to="/">Go to Control</Link></p></div>}
      </main>
      <div className="toasts" aria-live="polite">
        {toast && <div className={`toast ${toast.bad ? "bad" : ""}`}><p>{toast.text}</p><Button kind="quiet" onClick={dismissToast}>Dismiss</Button></div>}
      </div>
    </div>
  );
}

const Mark = () => <svg className="mark" viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="15" /><path d="M7 16h18M16 7v18" /></svg>;
