/**
 * What stands in front of the app: the sign-in screens without an account
 * session, then onboarding until it's finished, then the app.
 */
import { useEffect, useRef, useState } from "react";
import { ask } from "../api.ts";
import { App } from "../App.tsx";
import { Onboarding } from "../pages/Onboarding.tsx";
import { useApp } from "../state.ts";
import { Auth } from "./Auth.tsx";
import { Mark } from "./fields.tsx";
import { hasNotice, hasSession, setNotice } from "./session.ts";

type Onboarded = "unknown" | "needed" | "done";

/** Onboarding counts as done unless the service says otherwise, so a missing or failing check never blocks the app. */
const isDone = (answer: unknown): boolean =>
  !(typeof answer === "object" && answer !== null && "done" in answer && answer.done === false);

export function Gate() {
  const { connection } = useApp();
  const [onboarded, setOnboarded] = useState<Onboarded>("unknown");
  const wasIn = useRef(false);
  const out = connection === "needs-account" || connection === "signed-out";

  useEffect(() => {
    if (connection === "needs-account") {
      // Signed out from elsewhere, or the session ran out, while the app was open.
      if (wasIn.current && !hasNotice()) setNotice("You were signed out. Sign in again to carry on.");
      wasIn.current = false;
      setOnboarded("unknown");
    }
    if (connection === "open") wasIn.current = true;
  }, [connection]);

  useEffect(() => {
    if (out || onboarded !== "unknown" || !hasSession()) return;
    let live = true;
    ask("onboardingState").then(
      (answer) => { if (live) setOnboarded(isDone(answer) ? "done" : "needed"); },
      () => { if (live) setOnboarded("done"); },
    );
    return () => { live = false; };
  }, [out, onboarded, connection]);

  // The page's own screen for a missing launch key.
  if (connection === "signed-out") return <App />;
  if (connection === "needs-account") return <Auth />;
  if (onboarded === "needed") return <Onboarding onDone={() => setOnboarded("done")} />;
  if (onboarded === "unknown") {
    return <main className="auth" aria-busy="true"><Mark /><p className="unseen" role="status">Opening SPECIALISE</p></main>;
  }
  return <App />;
}
