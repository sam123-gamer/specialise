import { useEffect, useState } from "react";
import { ask, call } from "../api.ts";
import { Icon } from "../icons.tsx";
import { Button, Link } from "../parts.tsx";
import { attempt, useApp, useQuery } from "../state.ts";
import { Starters } from "./Starters.tsx";
import "../styles/onboarding.css";

interface Item { id: string; title: string; hint: string; to: string; done: boolean }

/** A yes or no from a call that might not exist yet or might fail. Null means it couldn't be checked, so the item is left out. */
function useCheck(read: () => Promise<boolean>): boolean | null {
  const [value, setValue] = useState<boolean | null>(null);
  useEffect(() => { let live = true; read().then((v) => live && setValue(v), () => live && setValue(null)); return () => { live = false; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return value;
}

/** "Get started": only things SPECIALISE can really check, ticked from real data. Goes away when done, or when closed. */
export function Checklist() {
  const { chats, projects } = useApp();
  const facts = useQuery("checklist", {});
  const host = useCheck(async () => ((await ask("hosts", {})) as { connected: boolean }[]).some(({ connected }) => connected));
  const mail = useCheck(async () => { const kind: string = (await call("accountState", {})).mail; return kind === "resend" || kind === "relay"; });
  // Only asks for zones once Cloudflare is connected; before that there are none to count.
  const domain = useCheck(async () => (await ask("hosts", {}) as { id: string; connected: boolean }[]).some(({ id, connected }) => id === "cloudflare" && connected)
    ? (await call("zones", {})).length > 0 : false);
  const phone = useCheck(async () => (await call("phoneAccess", {})).devices.length > 0);
  const [hidden, setHidden] = useState(false);
  if (!facts.data || facts.data.dismissed || hidden) return null;
  const f = facts.data;
  const items: Item[] = [
    { id: "agent", title: "Connect an agent or model", hint: "Who does the work.", to: "/connections", done: f.agent },
    { id: "project", title: "Open a project", hint: "Pick the folder agents should work in.", to: "/workbench", done: f.project || projects.length > 0 },
    { id: "task", title: "Run your first task", hint: "Describe what you want in the box above.", to: "/", done: f.firstTask || chats.length > 0 },
    ...(mail === null ? [] : [{ id: "email", title: "Get email delivery working", hint: "So sign-in codes reach your inbox.", to: "/account", done: mail }]),
    ...(host === null ? [] : [{ id: "host", title: "Connect a hosting account", hint: "So a finished site can go live.", to: "/connections", done: host }]),
    ...(domain === null ? [] : [{ id: "domain", title: "Add a domain", hint: "Point a name you own at your site.", to: "/domains", done: domain }]),
    ...(phone === null ? [] : [{ id: "phone", title: "Pair your iPhone", hint: "Watch and answer agents from your phone.", to: "/account", done: phone }]),
    { id: "2fa", title: "Turn on an authenticator app", hint: "A second step that doesn't depend on email.", to: "/account", done: f.authenticator },
  ];
  const left = items.filter(({ done }) => !done).length;
  if (left === 0) return null;
  const close = async () => { setHidden(true); await call("hideChecklist", {}).catch(() => {}); };
  return (
    <section className="checklist" aria-labelledby="checklist-title">
      <header>
        <h2 id="checklist-title">Get started</h2>
        <span className="count">{items.length - left} of {items.length} done</span>
        <Button kind="quiet" onClick={close} aria-label="Hide the getting-started list">Hide</Button>
      </header>
      <div className="meter" role="progressbar" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={items.length - left}><i style={{ width: `${((items.length - left) / items.length) * 100}%` }} /></div>
      {!f.firstTask && chats.length === 0 && <Starters />}
      <ul>
        {items.map((item) => (
          <li key={item.id} className={item.done ? "done" : ""}>
            <span className="tick" aria-hidden="true">{item.done && <Icon name="check" />}</span>
            <div><Link to={item.to}>{item.title}</Link><p>{item.hint}</p></div>
            <span className="sr">{item.done ? "Done" : "To do"}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** For the settings page: starts setup again from the top. */
export function RunSetupAgain() {
  return <Button onClick={() => attempt(async () => { await call("saveOnboarding", { done: false, step: "welcome", answers: {} }); location.reload(); })}>Run setup again</Button>;
}
