/**
 * The screens in front of the app: sign in, make an account, enter a code,
 * and reset a forgotten password. Each step is one centred card.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { call, SignedOut, type Output } from "../api.ts";
import { Button } from "../parts.tsx";
import { Alert, clock, CodeInput, Input, Mark, Password, passwordReady, problemOf, useCountdown, type Problem } from "./fields.tsx";
import { enter, setNotice, setTrusted, trustedFor, useNotice } from "./session.ts";
import "../styles/auth.css";

type Challenge = Output<"signUp">;
type SignedIn = Output<"verifyCode">;
type Start = "sign-in" | "create" | "forgot";

type Step =
  | { kind: Start }
  | { kind: "code"; challenge: Challenge; from: Start }
  | { kind: "reset"; challenge: Challenge }
  | { kind: "ended"; title: string; text: string; from: Start };

/** How long the service makes people wait before sending another code. */
const RESEND_WAIT = 30_000;

export function Auth() {
  const [state, setState] = useState<Output<"accountState"> | null>(null);
  const [step, setStep] = useState<Step | null>(null);
  const [email, setEmail] = useState("");
  const notice = useNotice();
  const [problem, setProblem] = useState<Problem | null>(null);

  const onCode = step?.kind === "code";
  useEffect(() => {
    let live = true;
    call("accountState").then((answer) => {
      if (!live) return;
      setState(answer);
      setStep((old) => old ?? { kind: answer.hasAccounts ? "sign-in" : "create" });
    }, (error: unknown) => {
      // A missing launch key moves the page to its own screen. Anything else shows here.
      if (live && !(error instanceof SignedOut)) setProblem(problemOf(error));
    });
    return () => { live = false; };
  }, [onCode]); // Asked again at the code step: whether the code was emailed is only known by then.

  const go = (next: Step) => {
    setNotice(null);
    setStep(next);
  };
  const signedIn = ({ session, trusted }: SignedIn, address: string) => {
    if (trusted) setTrusted(address, trusted);
    enter(session);
  };

  const outbox = state?.mail === "outbox";
  const kept = Boolean(state?.kept);
  const mac = state?.codes === "notification";
  const where = kept ? (mac ? "Your code is in a notification." : "Your code is in the terminal where SPECIALISE is running.")
    : mac ? "Email isn't set up yet, so your code is in a notification on this Mac." : "Email isn't set up on this computer yet, so your code is in the terminal where SPECIALISE is running.";
  let screen: ReactNode;
  if (!step) {
    screen = problem
      ? <Card title="Can't reach SPECIALISE" lead={problem.text}><Button kind="solid" className="button solid auth-submit" onClick={() => location.reload()}>Try again</Button></Card>
      : <Card title="Loading" lead="" quiet />;
  } else if (step.kind === "sign-in") {
    screen = <SignIn email={email} setEmail={setEmail} notice={notice} go={go} done={signedIn} />;
  } else if (step.kind === "create") {
    screen = <Create first={state?.hasAccounts === false} email={email} setEmail={setEmail} go={go} />;
  } else if (step.kind === "forgot") {
    screen = <Forgot email={email} setEmail={setEmail} go={go} />;
  } else if (step.kind === "code") {
    screen = <Code key={step.challenge.challenge} step={step} email={email} outbox={outbox || kept} where={where} go={go} done={signedIn} />;
  } else if (step.kind === "reset") {
    screen = <Reset key={step.challenge.challenge} challenge={step.challenge} email={email} outbox={outbox || kept} where={where} go={go} done={signedIn} />;
  } else if (step.kind === "ended") {
    screen = (
      <Card title={step.title} lead={step.text}>
        <Button kind="solid" className="button solid auth-submit" autoFocus onClick={() => go({ kind: step.from })}>Start again</Button>
      </Card>
    );
  } else {
    screen = null;
  }
  return (
    <main className="auth" id="main">
      {screen}
      {outbox && step && step.kind !== "code" && step.kind !== "reset" && (
        <p className="auth-foot-note">{mac ? where : "Email isn't set up on this computer yet, so codes appear in the terminal where SPECIALISE is running."}</p>
      )}
    </main>
  );
}

function Card({ title, lead, children, quiet }: { title: string; lead: ReactNode; children?: ReactNode; quiet?: boolean }) {
  return (
    <section className="auth-card" aria-labelledby="auth-title" aria-busy={quiet || undefined}>
      <Mark />
      <h1 id="auth-title" className={quiet ? "unseen" : undefined}>{title}</h1>
      {lead && <p className="auth-lead">{lead}</p>}
      {children}
    </section>
  );
}

/** Runs a form's request once at a time, and keeps its problem. */
function useForm() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const waiting = useCountdown(problem?.until) > 0;
  const run = (work: () => Promise<void>, field?: string) => async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy || waiting) return;
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      if (!(error instanceof SignedOut)) setProblem(problemOf(error, field));
    } finally {
      setBusy(false);
    }
  };
  return { busy, waiting, problem, setProblem, run };
}

const Link = ({ onClick, children }: { onClick(): void; children: ReactNode }) => (
  <button type="button" className="text-button" onClick={onClick}>{children}</button>
);

function SignIn({ email, setEmail, notice, go, done }: {
  email: string; setEmail(email: string): void; notice: string | null; go(step: Step): void; done(result: SignedIn, email: string): void;
}) {
  const [password, setPassword] = useState("");
  const form = useForm();
  const submit = form.run(async () => {
    if (!email.trim() || !password) throw new Error("Enter your email and password.");
    const trusted = trustedFor(email);
    const result = await call("signIn", { email, password, ...(trusted ? { trusted } : {}) });
    if ("session" in result) return done(result, email);
    go({ kind: "code", challenge: result, from: "sign-in" });
  });
  return (
    <Card title="Sign in to SPECIALISE" lead="Welcome back. Your agents are where you left them.">
      {notice && <p className="auth-notice" role="status">{notice}</p>}
      <form className="auth-form" noValidate onSubmit={submit}>
        <Input label="Email" type="email" autoComplete="username" name="email" value={email} onChange={setEmail} autoFocus={!email} />
        <Password value={password} onChange={setPassword} autoFocus={Boolean(email)}
          aside={<Link onClick={() => go({ kind: "forgot" })}>Forgot password?</Link>} />
        <Alert problem={form.problem} />
        <Button kind="solid" type="submit" className="button solid auth-submit" busy={form.busy} hold={form.waiting}>{form.busy ? "Signing in" : "Sign in"}</Button>
      </form>
      <p className="auth-switch">New here? <Link onClick={() => go({ kind: "create" })}>Create an account</Link></p>
    </Card>
  );
}

function Create({ first, email, setEmail, go }: { first: boolean; email: string; setEmail(email: string): void; go(step: Step): void }) {
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const form = useForm();
  const submit = form.run(async () => {
    if (!name.trim()) throw new Error("Enter your name.");
    if (!email.trim()) throw new Error("Enter your email address.");
    if (!passwordReady(password, email)) throw new Error("Choose a password that meets the rules below it.");
    const challenge = await call("signUp", { name, email, password });
    go({ kind: "code", challenge, from: "create" });
  }, "password");
  return (
    <Card title={first ? "Set up SPECIALISE" : "Create your account"}
      lead={first ? "Make the first account on this computer. It looks after settings everyone here shares, such as email." : "We'll email you a code to confirm it's your address."}>
      <form className="auth-form" noValidate onSubmit={submit}>
        <Input label="Name" autoComplete="name" name="name" value={name} onChange={setName} autoFocus />
        <Input label="Email" type="email" autoComplete="username" name="email" value={email} onChange={setEmail} />
        <Password label="Password" isNew value={password} onChange={setPassword} email={email} error={form.problem?.field === "password" ? form.problem.text : undefined} />
        <Alert problem={form.problem} quietly={Boolean(form.problem?.field)} />
        <Button kind="solid" type="submit" className="button solid auth-submit" busy={form.busy} hold={form.waiting}>{form.busy ? "Creating account" : "Create account"}</Button>
      </form>
      {!first && <p className="auth-switch">Already have an account? <Link onClick={() => go({ kind: "sign-in" })}>Sign in</Link></p>}
      {first && <p className="auth-switch">Have an account on another computer? Accounts stay on the computer they're made on, so make one here.</p>}
    </Card>
  );
}

function Forgot({ email, setEmail, go }: { email: string; setEmail(email: string): void; go(step: Step): void }) {
  const form = useForm();
  const submit = form.run(async () => {
    if (!email.trim()) throw new Error("Enter the email address you signed up with.");
    const challenge = await call("requestReset", { email });
    go({ kind: "reset", challenge });
  });
  return (
    <Card title="Reset your password" lead="Enter the email you signed up with. If it has an account, we'll send it a code.">
      <form className="auth-form" noValidate onSubmit={submit}>
        <Input label="Email" type="email" autoComplete="username" name="email" value={email} onChange={setEmail} autoFocus />
        <Alert problem={form.problem} />
        <Button kind="solid" type="submit" className="button solid auth-submit" busy={form.busy} hold={form.waiting}>{form.busy ? "Sending" : "Send a code"}</Button>
      </form>
      <p className="auth-switch"><Link onClick={() => go({ kind: "sign-in" })}>Back to sign in</Link></p>
    </Card>
  );
}

const ENDED: Record<string, string> = { expired: "This code has expired", used_up: "Too many wrong codes" };

/** Asking for another code, after the wait the service sets. */
function useResend(challenge: Challenge, onSent: (next: Challenge) => void, onEnded: (code: string, text: string) => void, local: boolean) {
  const [until, setUntil] = useState(() => Date.now() + RESEND_WAIT);
  const [said, setSaid] = useState("");
  const left = useCountdown(until);
  const [busy, setBusy] = useState(false);
  const resend = async (how: "resend" | "email") => {
    if (busy) return;
    setBusy(true);
    setSaid("");
    try {
      const next = how === "email" ? await call("emailInstead", { challenge: challenge.challenge }) : await call("resendCode", { challenge: challenge.challenge });
      setUntil(Date.now() + RESEND_WAIT);
      setSaid(local ? "There's a new code on this computer." : `We sent a new code to ${next.sentTo}.`);
      onSent(next);
    } catch (error) {
      const problem = problemOf(error);
      if (problem.code === "wait" && problem.until) setUntil(problem.until);
      else if (problem.code === "expired" || problem.code === "used_up") onEnded(problem.code, problem.text);
      else setSaid(problem.text);
    } finally {
      setBusy(false);
    }
  };
  return { left, said, busy, resend };
}

function Code({ step, email, outbox, where, go, done }: {
  step: Extract<Step, { kind: "code" }>; email: string; outbox: boolean; where: string; go(step: Step): void; done(result: SignedIn, email: string): void;
}) {
  const [challenge, setChallenge] = useState(step.challenge);
  const [code, setCode] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [trust, setTrust] = useState(false);
  const form = useForm();
  const end = (code: string, text: string) => go({ kind: "ended", title: ENDED[code] ?? "This attempt has ended", text, from: step.from });
  const again = useResend(challenge, setChallenge, end, outbox);
  const app = challenge.method === "app" && !recovery;

  const send = (given: string) => form.run(async () => {
    const wanted = recovery ? /^[a-z0-9]{5}-?[a-z0-9]{5}$/ : /^\d{6}$/;
    if (!wanted.test(given)) throw new Error(recovery ? "Enter a recovery code, such as abcde-fghij." : "Enter all 6 digits.");
    try {
      const result = await call("verifyCode", { challenge: challenge.challenge, code: recovery && !given.includes("-") ? `${given.slice(0, 5)}-${given.slice(5)}` : given, trustDevice: trust });
      if (!trust && !result.trusted) setTrusted(email, null); // Asked to sign in with a code, so any old trust here had ended.
      done(result, email);
    } catch (error) {
      const problem = problemOf(error);
      if (problem.code === "expired" || problem.code === "used_up") return end(problem.code, problem.text);
      setCode("");
      throw error;
    }
  }, "code")();

  const purpose = challenge.purpose;
  const title = recovery ? "Use a recovery code" : app ? "Enter your authenticator code" : purpose === "verify" ? "Confirm your email" : outbox ? "Enter your code" : "Check your email";
  const lead = recovery ? "Enter one of the recovery codes you saved when you turned on the authenticator app. Each one works once."
    : app ? "Open your authenticator app and enter the 6-digit code for SPECIALISE."
    : outbox ? `Your 6-digit code is on this computer, not in your email. ${purpose === "verify" ? "Enter it to confirm your address." : "Enter it to finish signing in."}`
    : <>We sent a 6-digit code to <b className="auth-address">{challenge.sentTo}</b>. {purpose === "verify" ? "Enter it to confirm your address." : "Enter it to finish signing in."}</>;
  const problem = form.problem;
  const fieldError = problem && problem.code === "wrong_code" ? problem.text : undefined;
  return (
    <Card title={title} lead={lead}>
      {outbox && !app && !recovery && (
        <p className="auth-notice">{where}</p>
      )}
      <form className="auth-form" noValidate onSubmit={(event) => { event.preventDefault(); void send(code); }}>
        <CodeInput label={recovery ? "Recovery code" : "Code"} value={code} onChange={setCode} recovery={recovery} busy={form.busy}
          onComplete={(full) => void send(full)} error={fieldError} />
        <label className="check auth-trust">
          <input type="checkbox" checked={trust} onChange={(event) => setTrust(event.target.checked)} />
          <span>Trust this device for 30 days</span>
          <small>Skip the code when you sign in here. Leave this off on a shared computer.</small>
        </label>
        <Alert problem={problem} quietly={Boolean(fieldError)} />
        <Button kind="solid" type="submit" className="button solid auth-submit" busy={form.busy}>{form.busy ? "Checking" : purpose === "verify" ? "Confirm" : "Sign in"}</Button>
      </form>
      <div className="auth-more">
        {!app && !recovery && (
          <Button kind="quiet" hold={again.left > 0} busy={again.busy} onClick={() => again.resend("resend")}>
            {again.left > 0 ? <>Send a new code in <span className="tabular">{clock(again.left)}</span></> : "Send a new code"}
          </Button>
        )}
        {app && <Button kind="quiet" busy={again.busy} onClick={() => again.resend("email")}>Email me a code instead</Button>}
        {purpose === "sign-in" && (
          <Button kind="quiet" onClick={() => { setRecovery(!recovery); setCode(""); form.setProblem(null); }}>
            {recovery ? "Use a 6-digit code instead" : "Use a recovery code"}
          </Button>
        )}
        <Button kind="quiet" onClick={() => go({ kind: step.from })}>Start again</Button>
      </div>
      <p className="unseen" role="status">{again.said}</p>
      {again.said && <p className="auth-said" aria-hidden="true">{again.said}</p>}
    </Card>
  );
}

function Reset({ challenge: first, email, outbox, where, go, done }: {
  challenge: Challenge; email: string; outbox: boolean; where: string; go(step: Step): void; done(result: SignedIn, email: string): void;
}) {
  const [challenge, setChallenge] = useState(first);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  /** Asked for once the account turns out to have an authenticator app. */
  const [second, setSecond] = useState<string | null>(null);
  const form = useForm();
  const end = (code: string, text: string) => go({ kind: "ended", title: ENDED[code] ?? "This attempt has ended", text, from: "forgot" });
  const again = useResend(challenge, setChallenge, end, outbox);
  const passwordBox = useRef<HTMLDivElement>(null);
  const submit = form.run(async () => {
    if (!/^\d{6}$/.test(code)) throw new Error("Enter all 6 digits of the code.");
    if (!passwordReady(password, email)) throw new Error("Choose a password that meets the rules below it.");
    if (second !== null && !second.trim()) throw new Error("Enter a code from your authenticator app, or a recovery code.");
    try {
      const result = await call("resetPassword", { challenge: challenge.challenge, code, password, ...(second !== null ? { second: second.trim() } : {}) });
      setTrusted(email, null); // A reset forgets every trusted device.
      done(result, email);
    } catch (error) {
      const problem = problemOf(error);
      if (problem.code === "expired" || problem.code === "used_up") return end(problem.code, problem.text);
      if (problem.code === "second_step") return setSecond("");
      if (problem.code === "wrong_code") { if (second !== null) setSecond(""); else setCode(""); }
      throw error;
    }
  }, "password");
  const problem = form.problem;
  return (
    <Card title="Choose a new password" lead={<>If <b className="auth-address">{challenge.sentTo}</b> has an account, {outbox ? "there's a code for it on this computer" : "we sent it a code"}. Enter it with your new password.</>}>
      {outbox && <p className="auth-notice">{where}</p>}
      <form className="auth-form" noValidate onSubmit={submit}>
        {/* Tells password managers which account the new password is for. */}
        <input className="unseen" type="email" name="email" autoComplete="username" value={email} readOnly tabIndex={-1} aria-hidden="true" />
        <CodeInput label="Code" value={code} onChange={setCode} busy={form.busy} error={problem?.code === "wrong_code" ? problem.text : undefined}
          onComplete={() => passwordBox.current?.querySelector("input")?.focus()} />
        <div ref={passwordBox}>
          <Password label="New password" isNew value={password} onChange={setPassword} email={email} error={problem?.field === "password" ? problem.text : undefined} />
        </div>
        {second !== null && (
          <CodeInput recovery label="Code from your authenticator app, or a recovery code" value={second} onChange={setSecond} busy={form.busy}
            error={problem?.code === "wrong_code" ? problem.text : undefined} />
        )}
        <p className="hint">This signs you out everywhere else, and trusted devices will need a code again.</p>
        <Alert problem={problem} quietly={problem?.code === "wrong_code" || problem?.field === "password"} />
        <Button kind="solid" type="submit" className="button solid auth-submit" busy={form.busy}>{form.busy ? "Saving" : "Save and sign in"}</Button>
      </form>
      <div className="auth-more">
        <Button kind="quiet" hold={again.left > 0} busy={again.busy} onClick={() => again.resend("resend")}>
          {again.left > 0 ? <>Send a new code in <span className="tabular">{clock(again.left)}</span></> : "Send a new code"}
        </Button>
        <Button kind="quiet" onClick={() => go({ kind: "sign-in" })}>Back to sign in</Button>
      </div>
      <p className="unseen" role="status">{again.said}</p>
      {again.said && <p className="auth-said" aria-hidden="true">{again.said}</p>}
    </Card>
  );
}
