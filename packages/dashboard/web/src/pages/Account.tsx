/** The signed-in person's settings: profile, password, authenticator app, sessions, and email delivery. */
import { useState, type FormEvent, type ReactNode } from "react";
import { call, type Output } from "../api.ts";
import { Alert, Input, Password, passwordReady, problemOf, CodeInput, type Problem } from "../auth/fields.tsx";
import { leave, signOut } from "../auth/session.ts";
import { Ago, Button, Page, Waiting } from "../parts.tsx";
import { toast, useQuery } from "../state.ts";
import { RunSetupAgain } from "../onboarding/Checklist.tsx";
import { Phones } from "./Phones.tsx";
import "../styles/auth.css";

/** Runs one request at a time and keeps its problem for the form. */
function useAct() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const act = (work: () => Promise<void>) => async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try { await work(); } catch (error) { setProblem(problemOf(error)); } finally { setBusy(false); }
  };
  return { busy, problem, act, setProblem };
}

const Section = ({ title, lead, children }: { title: string; lead?: ReactNode; children: ReactNode }) => (
  <section className="acct"><h2>{title}</h2>{lead && <p>{lead}</p>}{children}</section>
);

export function Account() {
  const me = useQuery("me", {});
  const user = me.data;
  return (
    <Page title="Account" lead="Your sign-in, security and sessions.">
      <Waiting loading={me.loading && !user} error={me.error} reload={me.reload} what="your account" />
      {user && <>
        <Profile user={user} reload={me.reload} />
        <Password2 />
        <Authenticator on={user.secondStep === "app"} reload={me.reload} />
        <Sessions />
        <Phones />
        {user.owner && <Mail user={user} reload={me.reload} />}
        <RunSetupAgain />
        <Danger />
      </>}
    </Page>
  );
}

type Me = Output<"me">;

function Profile({ user, reload }: { user: Me; reload(): unknown }) {
  const [name, setName] = useState(user.name);
  const f = useAct();
  return (
    <Section title="Profile">
      <form onSubmit={f.act(async () => { await call("renameAccount", { name }); toast("Name saved.", false); await reload(); })}>
        <Input label="Name" autoComplete="name" value={name} onChange={setName} />
        <p>Email: {user.email}</p>
        <Alert problem={f.problem} />
        <div className="acct-row"><Button type="submit" busy={f.busy}>Save name</Button></div>
      </form>
    </Section>
  );
}

function Password2() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const f = useAct();
  return (
    <Section title="Change password" lead="This signs you out everywhere else.">
      <form onSubmit={f.act(async () => {
        if (!passwordReady(next)) throw new Error("Choose a password that meets the rules below it.");
        await call("changePassword", { current, next });
        setCurrent(""); setNext("");
        toast("Password changed.", false);
      })}>
        <Password label="Current password" value={current} onChange={setCurrent} />
        <Password label="New password" isNew value={next} onChange={setNext} />
        <Alert problem={f.problem} />
        <div className="acct-row"><Button type="submit" busy={f.busy}>Change password</Button></div>
      </form>
    </Section>
  );
}

function Authenticator({ on, reload }: { on: boolean; reload(): unknown }) {
  const [setup, setSetup] = useState<Output<"startAuthenticator"> | null>(null);
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [password, setPassword] = useState("");
  const [asking, setAsking] = useState<"off" | "new" | null>(null);
  const f = useAct();
  const copy = () => navigator.clipboard.writeText((codes ?? []).join("\n")).then(() => toast("Copied.", false), () => toast("Couldn't copy. Select the codes and copy them.", true));
  return (
    <Section title="Authenticator app" lead={on ? "On. Sign-in asks for a code from your app." : "Use an app such as 1Password or Google Authenticator for sign-in codes."}>
      {codes && (
        <>
          <p>Save these recovery codes now. Each works once, and they won't be shown again.</p>
          <ul className="acct-codes" aria-label="Recovery codes">{codes.map((one) => <li key={one}>{one}</li>)}</ul>
          <div className="acct-row"><Button onClick={copy}>Copy codes</Button><Button kind="solid" onClick={() => setCodes(null)}>I've saved them</Button></div>
        </>
      )}
      {!codes && setup && (
        <form onSubmit={f.act(async () => {
          const result = await call("confirmAuthenticator", { code });
          setCodes(Array.isArray(result) ? result : (result as { codes: string[] }).codes);
          setSetup(null); setCode(""); await reload();
        })}>
          <img className="acct-qr" alt="QR code to scan with your authenticator app" src={"data:image/svg+xml;utf8," + encodeURIComponent(setup.qr)} />
          <p>Can't scan it? Enter this key in your app:</p>
          <p className="acct-key">{setup.secret}</p>
          <CodeInput label="Code from your app" value={code} onChange={setCode} error={undefined} />
          <Alert problem={f.problem} />
          <div className="acct-row"><Button kind="solid" type="submit" busy={f.busy}>Turn on</Button><Button onClick={() => setSetup(null)}>Cancel</Button></div>
        </form>
      )}
      {!codes && !setup && !asking && (
        <div className="acct-row">
          {!on && <Button kind="solid" onClick={f.act(async () => setSetup(await call("startAuthenticator")))} busy={f.busy}>Set up authenticator app</Button>}
          {on && <Button onClick={() => setAsking("new")}>New recovery codes</Button>}
          {on && <Button className="button danger" onClick={() => setAsking("off")}>Turn off</Button>}
          <Alert problem={f.problem} />
        </div>
      )}
      {!codes && asking && (
        <form onSubmit={f.act(async () => {
          if (asking === "off") { await call("turnOffAuthenticator", { password }); toast("Authenticator app turned off.", false); }
          else setCodes(await call("newRecoveryCodes", { password }));
          setPassword(""); setAsking(null); await reload();
        })}>
          <Password label="Your password" value={password} onChange={setPassword} />
          <Alert problem={f.problem} />
          <div className="acct-row"><Button type="submit" kind="solid" busy={f.busy}>Continue</Button><Button onClick={() => { setAsking(null); f.setProblem(null); }}>Cancel</Button></div>
        </form>
      )}
    </Section>
  );
}

function Sessions() {
  const list = useQuery("accountSessions", {});
  const f = useAct();
  const others = (list.data ?? []).filter((one) => !one.current).length;
  return (
    <Section title="Where you're signed in">
      <Waiting loading={list.loading && !list.data} error={list.error} reload={list.reload} what="sessions" />
      <ul className="acct-list">
        {(list.data ?? []).map((one) => (
          <li key={one.id}>
            <span>{one.label}{one.current ? " (this browser)" : ""}<br /><small>Last active <Ago time={one.lastSeenAt} /></small></span>
            {!one.current && <Button kind="quiet" onClick={f.act(async () => { await call("endSession", { id: one.id }); await list.reload(); })}>Sign out</Button>}
          </li>
        ))}
      </ul>
      <Alert problem={f.problem} />
      <div className="acct-row">
        {others > 0 && <Button onClick={f.act(async () => { await call("endOtherSessions"); await list.reload(); })} busy={f.busy}>Sign out everywhere else</Button>}
        <Button kind="solid" onClick={() => void signOut()}>Sign out</Button>
      </div>
    </Section>
  );
}

function Mail({ user, reload }: { user: Me; reload(): unknown }) {
  const [key, setKey] = useState("");
  const [from, setFrom] = useState(user.mailFrom ?? "");
  const f = useAct();
  return (
    <Section title="Email delivery" lead={user.mail === "resend" ? "Sign-in codes are sent with your Resend key."
      : user.mail === "relay" ? "Sign-in codes are sent by SPECIALISE. Add your own Resend key to send from your domain."
      : "Not set up. Codes show on this computer instead of by email."}>
      <form onSubmit={f.act(async () => {
        await call("setUpEmail", { ...(key ? { key } : {}), from: from.trim() });
        setKey(""); toast("Email delivery saved.", false); await reload();
      })}>
        {user.keyFrom === "environment"
          ? <p className="hint">Using the key in RESEND_API_KEY. Remove it from your shell settings and restart SPECIALISE to use a saved key instead.</p>
          : <Input label="Resend API key" autoComplete="off" value={key} onChange={setKey}
              hint={user.keyFrom === "keychain" ? "A key is saved in your keychain. Leave this empty to keep it." : "Starts with re_. Stored in your keychain. Or set RESEND_API_KEY in your shell and restart SPECIALISE."} />}
        {user.fromLocked
          ? <p className="hint">The sender comes from SPECIALISE_MAIL_FROM.</p>
          : <Input label="From address" autoComplete="off" value={from} onChange={setFrom}
              hint={`Use an address on a domain you've verified in Resend, such as SPECIALISE <login@yourdomain.com>. Left empty, mail comes from ${user.testSender}, which only reaches the email that owns your Resend account.`} />}
        <Alert problem={f.problem} />
        <div className="acct-row">
          <Button kind="solid" type="submit" busy={f.busy}>Save</Button>
          {user.mail !== "outbox" && <Button onClick={f.act(async () => { await call("sendTestEmail"); toast(`Test email sent to ${user.email}.`, false); })}>Send a test email</Button>}
        </div>
      </form>
    </Section>
  );
}

function Danger() {
  const [asking, setAsking] = useState(false);
  const [password, setPassword] = useState("");
  const f = useAct();
  return (
    <Section title="Delete account" lead="This removes your account and signs you out everywhere. It can't be undone. Chats, saved keys and connections on this computer stay for the next account.">
      {!asking ? <div className="acct-row"><Button className="button danger" onClick={() => setAsking(true)}>Delete account</Button></div> : (
        <form onSubmit={f.act(async () => { await call("deleteAccount", { password }); leave("Your account was deleted."); })}>
          <Password label="Your password" value={password} onChange={setPassword} />
          <Alert problem={f.problem} />
          <div className="acct-row"><Button className="button danger" type="submit" busy={f.busy}>Delete my account</Button><Button onClick={() => setAsking(false)}>Cancel</Button></div>
        </form>
      )}
    </Section>
  );
}
