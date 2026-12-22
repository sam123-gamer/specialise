import type { z } from "zod";
import type { Api } from "../../server/api.ts";
import type { Live } from "../../shared/types.ts";

const SLOT = "specialise-key";

/**
 * The key arrives after # in the link: directly (the app), or as a one-time ticket that spc's links carry.
 * Keep the key for this tab only, and take the fragment out of the address bar.
 */
const fragment = new URLSearchParams(location.hash.slice(1));
const given = fragment.get("key");
const ticket = fragment.get("ticket");
if (given) sessionStorage.setItem(SLOT, given);
if (given || ticket) history.replaceState(null, "", location.pathname + location.search);
const redeemed: Promise<void> = ticket ? fetch("/cli/redeem", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticket }),
}).then(async (response) => {
  const body = await response.json().catch(() => ({})) as { key?: string };
  if (response.ok && body.key) sessionStorage.setItem(SLOT, body.key);
}).catch(() => undefined) : Promise.resolve();
const readKey = (): string => sessionStorage.getItem(SLOT) ?? "";

/** The account session. Kept between launches, unlike the launch key. */
export const SESSION = "specialise-session";
/** Lets this device skip the emailed code for 30 days, if the person asked. */
export const TRUSTED = "specialise-trusted";
const headers = (): Record<string, string> => {
  const session = localStorage.getItem(SESSION);
  return { authorization: `Bearer ${readKey()}`, ...(session ? { "x-specialise-session": session } : {}) };
};

type Name = keyof Api;
export type Input<N extends Name> = z.input<Api[N]["input"]>;
export type Output<N extends Name> = Awaited<ReturnType<Api[N]["run"]>>;

/** The launch key is missing or old: the page needs the link from the terminal. */
export class SignedOut extends Error {}
/** The account isn't signed in, or its session ended. */
export class NeedsAccount extends Error {}

/** An error the service explained, with its code when it gave one. */
export class Refused extends Error {
  readonly code: string | undefined;
  readonly retryAfter: number | undefined;
  constructor(message: string, code?: string, retryAfter?: number) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

/** Hears when the page loses its launch key or its account session, from any request. */
const lost = new Set<(why: "signed-out" | "needs-account") => void>();
export const onLost = (listener: (why: "signed-out" | "needs-account") => void): (() => void) => {
  lost.add(listener);
  return () => void lost.delete(listener);
};
const lose = (why: "signed-out" | "needs-account") => { for (const listener of lost) listener(why); };

/**
 * Asks the service by name, without checking the name or the answer's shape.
 * For requests another part of the app adds later; check what comes back.
 */
export async function ask(name: string, input: unknown = {}): Promise<unknown> {
  await redeemed;
  let response: Response;
  try {
    response = await fetch(`/api/${encodeURIComponent(name)}`, { method: "POST", headers: headers(), body: JSON.stringify(input) });
  } catch {
    throw new Error("SPECIALISE isn't running. Start it again from the terminal.");
  }
  const body = await response.json().catch(() => ({})) as { error?: string; code?: string; retryAfter?: number | null };
  if (response.status === 401 && body.code === "signed_out") {
    localStorage.removeItem(SESSION);
    lose("needs-account");
    throw new NeedsAccount(body.error ?? "Sign in to carry on.");
  }
  if (response.status === 401) {
    lose("signed-out");
    throw new SignedOut("This page needs a new link. Open the one shown in the terminal.");
  }
  if (!response.ok) throw new Refused(body.error ?? "Something went wrong.", body.code, body.retryAfter ?? undefined);
  return body;
}

export async function call<N extends Name>(name: N, ...[input]: Record<string, never> extends Input<N> ? [Input<N>?] : [Input<N>]): Promise<Output<N>> {
  return await ask(name, input ?? {}) as Output<N>; // The service's own type says what each request returns.
}

/** Follows what happens, for as long as the service runs. Settles when the connection ends. */
export async function follow(onOpen: () => void, onMessage: (message: Live) => void, signal?: AbortSignal): Promise<void> {
  await redeemed;
  const response = await fetch("/api/live", { headers: headers(), ...(signal ? { signal } : {}) });
  if (response.status === 401) {
    const { code } = await response.json().catch(() => ({})) as { code?: string };
    if (code === "signed_out") localStorage.removeItem(SESSION);
    throw code === "signed_out" ? new NeedsAccount() : new SignedOut();
  }
  if (!response.ok || !response.body) throw new Error("No connection");
  onOpen();
  let buffer = "";
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += value;
    for (let end = buffer.indexOf("\n\n"); end !== -1; end = buffer.indexOf("\n\n")) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (block.startsWith("data: ")) onMessage(JSON.parse(block.slice(6)) as Live);
    }
  }
}
