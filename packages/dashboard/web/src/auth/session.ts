/** Keeping the account session in this browser, and leaving it. */
import { useSyncExternalStore } from "react";
import { call, SESSION, TRUSTED } from "../api.ts";
import { start, stop } from "../state.ts";

/** Something to tell the person on the sign-in screen, such as why they're there. */
let notice: string | null = null;
const hearers = new Set<() => void>();
export function setNotice(text: string | null): void {
  notice = text;
  for (const hear of hearers) hear();
}
export const hasNotice = (): boolean => notice !== null;
export const useNotice = (): string | null => useSyncExternalStore((hear) => {
  hearers.add(hear);
  return () => void hearers.delete(hear);
}, () => notice);

/** Trusted-device tokens, one per email address, so two people can share a computer. */
function trustedTokens(): Record<string, string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(TRUSTED) ?? "{}");
    if (typeof saved !== "object" || saved === null || Array.isArray(saved)) return {};
    return Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}
const tidy = (email: string) => email.trim().toLowerCase();
export const trustedFor = (email: string): string | undefined => trustedTokens()[tidy(email)];
export function setTrusted(email: string, token: string | null): void {
  const all = trustedTokens();
  if (token) all[tidy(email)] = token;
  else delete all[tidy(email)];
  if (Object.keys(all).length > 0) localStorage.setItem(TRUSTED, JSON.stringify(all));
  else localStorage.removeItem(TRUSTED);
}

export const hasSession = (): boolean => Boolean(localStorage.getItem(SESSION));

/** Keeps the new session and opens the app's live connection. */
export function enter(session: string): void {
  localStorage.setItem(SESSION, session);
  setNotice(null);
  void start();
}

/** Ends the connection and goes back to the sign-in screen, saying why. */
export function leave(why: string | null): void {
  localStorage.removeItem(SESSION);
  setNotice(why);
  stop("needs-account");
}

/** Signs this browser out. Leaves even if the service can't be reached, since the session is forgotten here either way. */
export async function signOut(): Promise<void> {
  await call("signOut").catch(() => {});
  leave("You've signed out.");
}
