/** Who is using the page, and the account requests it can make. */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { Accounts, AccountError, MailNotSetUp, MailUnreachable, Outbox, ResendMailer, testEmail, type Email, type Mailer } from "@specialise/accounts";
import type { KeyStore } from "@specialise/engine";
import { z } from "zod";
import type { Store } from "./store.ts";

export interface Caller {
  /** The page's account session, if it sent one. */
  session: string | null;
  device: string;
}

const callers = new AsyncLocalStorage<Caller>();
export const asCaller = <T>(caller: Caller, work: () => T): T => callers.run(caller, work);
export const caller = (): Caller => callers.getStore() ?? { session: null, device: "This computer" };

/** "Chrome on macOS", from what the browser says about itself. */
export function deviceLabel(agent = ""): string {
  const app = /Electron\//.test(agent) ? "SPECIALISE app" : /Edg\//.test(agent) ? "Edge" : /Firefox\//.test(agent) ? "Firefox"
    : /Chrome\//.test(agent) ? "Chrome" : /Safari\//.test(agent) ? "Safari" : "A browser";
  const system = /iPhone|iPad/.test(agent) ? "iOS" : /Android/.test(agent) ? "Android" : /Mac OS X|Macintosh/.test(agent) ? "macOS"
    : /Windows/.test(agent) ? "Windows" : /Linux/.test(agent) ? "Linux" : "an unknown system";
  return `${app} on ${system}`;
}

/** Sends through your own Resend key or SPECIALISE's relay. An email that stays here goes to whoever started SPECIALISE: a notification in the Mac app (which hands it to `print`), the terminal otherwise. */
class Mail implements Mailer {
  #current: Mailer;
  readonly #outbox: Outbox;
  /** Whether the latest email stayed on this computer because the relay couldn't carry it. */
  kept = false;

  constructor(print: (email: Email, code?: string) => void) {
    // The code is read here, once, and handed on, so whoever shows it never parses email text.
    this.#outbox = new Outbox((email) => print(email, codeIn(email.text)));
    this.#current = this.#outbox;
  }

  get kind(): Mailer["kind"] {
    return this.#current.kind;
  }

  use(mailer: Mailer | null): void {
    this.#current = mailer ?? this.#outbox;
  }

  async send(email: Email): Promise<void> {
    const current = this.#current;
    this.kept = false;
    try {
      await current.send(email);
    } catch (error) {
      // When delivery itself is broken (the relay can't be reached or isn't working, or Resend turns down the key or
      // sender), the code still has to reach the person, so it stays on this computer. An answer about this one email
      // (the address is refused, or it's busy) is passed on, so a mistyped address is never confirmed.
      const broken = (current.kind === "relay" && error instanceof MailUnreachable) || error instanceof MailNotSetUp;
      if (!broken) throw error;
      const cause = error.cause instanceof Error ? error.cause.cause ?? error.cause : error.cause;
      const where = current.kind === "relay" ? "SPECIALISE's email relay" : "Resend";
      console.error(`${where} couldn't send this (${cause instanceof Error ? cause.message : error.message}), so this email stays on this computer.`);
      this.kept = true;
      await this.#outbox.send(email);
    }
  }
}

const RESEND_KEY = "resend-api-key";
const PEPPER_KEY = "accounts-pepper";

/**
 * Used until a sender on your own domain is saved. Resend lets any key send from it,
 * but only to the email address that owns the Resend account.
 */
export const TEST_SENDER = "SPECIALISE <onboarding@resend.dev>";

/** RESEND_API_KEY in the environment wins over a key saved in the keychain. */
const envKey = (): string | undefined => process.env.RESEND_API_KEY?.trim() || undefined;

/** Tests point Resend at a stand-in on this computer. Nothing else may change where the key is sent. */
const resendBase = (): string | undefined => {
  const given = process.env.SPECIALISE_RESEND_URL;
  return given && /^http:\/\/127\.0\.0\.1:\d+$/.test(given) ? given : undefined;
};
const resend = (key: string, from: string): ResendMailer => {
  const base = resendBase();
  return new ResendMailer({ key, from, ...(base ? { base } : {}) });
};

const RELAY = "https://specialise.sammit-b13.workers.dev/api/mail";
/** Another relay must use https, except a stand-in on this computer. */
const relayGiven = (): string | undefined => {
  const given = process.env.SPECIALISE_MAIL_RELAY;
  return given && (/^https:\/\/[^\s]+$/.test(given) || /^http:\/\/127\.0\.0\.1:\d+(\/[\w/-]*)?$/.test(given)) ? given : undefined;
};
/** Tests must never send real mail, so under the test runner only a stand-in is used. */
const staysHere = (): boolean =>
  process.env.SPECIALISE_MAIL === "outbox" || Boolean(process.env.NODE_TEST_CONTEXT && !process.env.SPECIALISE_MAIL_RELAY && !resendBase());

/**
 * SPECIALISE's own relay. A relay that isn't there (404), is down (5xx) or isn't the relay at all
 * (not JSON) counts as unreachable, so the code stays on this computer. Only an answer that
 * refuses this email (4xx) is passed on.
 */
class Relay implements Mailer {
  readonly kind = "relay";
  readonly #url: string;

  constructor(url: string) {
    this.#url = url;
  }

  async send({ to, template }: Email): Promise<void> {
    if (!template) throw new Error("This email has no template, so it can't be sent through SPECIALISE.");
    const { name, ...fields } = template;
    const response = await fetch(this.#url, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ template: name, to, ...fields }),
    }).catch((cause: unknown) => {
      throw new MailUnreachable("Couldn't reach the email service. Check your connection and try again.", { cause });
    });
    const json = (response.headers.get("content-type") ?? "").toLowerCase().includes("json");
    // Anything but an answer about this one email (422: the address; 429: busy) means the relay isn't working for us.
    if ((response.status >= 400 && response.status !== 422 && response.status !== 429) || (!json && response.status !== 429)) {
      await response.arrayBuffer().catch(() => undefined);
      throw new MailUnreachable(`The email relay answered ${response.status}.`);
    }
    if (response.ok) return;
    const body: unknown = await response.json().catch(() => null);
    const why = typeof body === "object" && body !== null && "message" in body && typeof body.message === "string" ? body.message : `It answered ${response.status}.`;
    if (response.status === 429) throw new Error("The email service is busy. Wait a minute and ask for a new code.");
    throw new Error(`The email couldn't be sent. ${why}`);
  }
}
const relay = (): Relay => new Relay(relayGiven() ?? RELAY);

/** Where codes show up when they aren't emailed: something handed in to carry them (the Mac app's notification), or the terminal. */
const codeIn = (text: string): string | undefined => /\b\d{6}\b/.exec(text)?.[0];

export const codeRoute = (print: unknown): "notification" | "terminal" => (print ? "notification" : "terminal");

export async function createAccounts(options: { database: string; keys: KeyStore; store: Store; print?(email: Email, code?: string): void }) {
  const { keys, store } = options;
  const mail = new Mail(options.print ?? ((email, code) => {
    // In the background the output goes to service.log, which shouldn't hold a code.
    if (process.env.SPECIALISE_SERVICE) return console.log(`A code for ${email.to} wasn't emailed. Run SPECIALISE in a terminal to see codes.`);
    console.log(`\nThis email wasn't sent, so here is what it says, for ${email.to}:\n  ${email.subject}${code ? `\n  Code: ${code}` : ""}\n`);
  }));
  const configure = async () => {
    if (staysHere()) return mail.use(null);
    const key = envKey() || await keys.get(RESEND_KEY);
    const from = process.env.SPECIALISE_MAIL_FROM?.trim() || store.setting<string | null>("mail-from", null) || TEST_SENDER;
    mail.use(key ? resend(key, from) : relay());
  };
  await configure().catch((error: unknown) => {
    console.error(`Your Resend settings aren't working: ${error instanceof Error ? error.message : String(error)} SPECIALISE will send codes instead.`);
    mail.use(staysHere() ? null : relay());
  });
  // Seals codes with a secret kept in the keychain, apart from the database. Without a keychain the package keeps its own.
  const pepper = await keys.get(PEPPER_KEY).catch(() => undefined) ?? await (async () => {
    const made = randomBytes(32).toString("base64url");
    return await keys.set(PEPPER_KEY, made).then(() => made, () => undefined);
  })();
  const accounts = new Accounts({ database: options.database, mailer: mail, ...(pepper ? { pepper: () => pepper } : {}) });

  const session = () => {
    const { session: given } = caller();
    if (!given) throw new AccountError("signed_out", "Sign in to carry on.");
    return given;
  };
  const me = () => {
    const user = accounts.session(session());
    if (!user) throw new AccountError("signed_out", "You've been signed out. Sign in again.");
    return user;
  };
  const device = () => ({ label: caller().device });

  const email = z.string().trim().max(254, "That email address is too long.");
  const password = z.string().max(200, "Use 200 characters or fewer.");
  const codeInput = z.string().trim().min(1, "Enter the code.").max(20, "That code is too long.");
  const challenge = z.string().min(10, "This attempt has ended. Start again.").max(64, "This attempt has ended. Start again.");
  const none = z.object({});
  const method = <S extends z.ZodType, R>(input: S, run: (input: z.infer<S>) => R | Promise<R>) => ({ input, run });
  /** Anyone with the page's link can make these, before signing in. */
  const open = <S extends z.ZodType, R>(input: S, run: (input: z.infer<S>) => R | Promise<R>) => ({ input, run, open: true as const });

  const methods = {
    accountState: open(none, () => ({ hasAccounts: accounts.count() > 0, mail: mail.kind, codes: codeRoute(options.print), kept: mail.kept })),
    // Once the owner exists, only someone signed in may add accounts.
    signUp: open(z.object({ email, name: z.string().max(200), password }), (input) => {
      if (accounts.count() > 0) me();
      return accounts.signUp({ ...input, device: device() });
    }),
    signIn: open(z.object({ email, password, trusted: z.string().max(100).optional() }), (input) => accounts.signIn({ ...input, device: device() })),
    verifyCode: open(z.object({ challenge, code: codeInput, trustDevice: z.boolean().optional() }), (input) => accounts.verify({ ...input, device: device() })),
    resendCode: open(z.object({ challenge }), ({ challenge: id }) => accounts.resend(id)),
    emailInstead: open(z.object({ challenge }), ({ challenge: id }) => accounts.emailInstead(id)),
    requestReset: open(z.object({ email }), ({ email: address }) => accounts.requestReset({ email: address, device: device() })),
    resetPassword: open(z.object({ challenge, code: codeInput, password, second: z.string().trim().max(40).optional() }), (input) => accounts.resetPassword({ ...input, device: device() })),

    me: method(none, async () => {
      const user = me();
      const owner = accounts.isOwner(user.id);
      // Only where the key comes from, never the key.
      const keyFrom: "environment" | "keychain" | null = !owner ? null : envKey() ? "environment"
        : await keys.get(RESEND_KEY).catch(() => undefined) ? "keychain" : null;
      return {
        ...user, owner, mail: mail.kind, keyFrom, keySaved: keyFrom !== null,
        mailFrom: store.setting<string | null>("mail-from", null),
        fromLocked: Boolean(process.env.SPECIALISE_MAIL_FROM?.trim()), testSender: TEST_SENDER,
      };
    }),
    renameAccount: method(z.object({ name: z.string().trim().min(1, "Enter your name.").max(80) }), ({ name }) => accounts.rename(session(), name)),
    signOut: method(none, () => accounts.signOut(session())),
    accountSessions: method(none, () => accounts.sessions(session())),
    endSession: method(z.object({ id: z.string().max(40) }), ({ id }) => accounts.endSession(session(), id)),
    endOtherSessions: method(none, () => accounts.endOthers(session())),
    accountActivity: method(none, () => accounts.activity(session())),
    changePassword: method(z.object({ current: password, next: password }), ({ current, next }) => accounts.changePassword(session(), current, next)),
    startAuthenticator: method(none, () => accounts.startApp(session())),
    confirmAuthenticator: method(z.object({ code: codeInput }), ({ code }) => accounts.confirmApp(session(), code)),
    turnOffAuthenticator: method(z.object({ password }), ({ password: given }) => accounts.turnOffApp(session(), given)),
    newRecoveryCodes: method(z.object({ password }), ({ password: given }) => accounts.newRecoveryCodes(session(), given)),
    deleteAccount: method(z.object({ password }), ({ password: given }) => accounts.deleteAccount(session(), given)),
    /** Only the computer's first account can change where mail comes from. */
    setUpEmail: method(z.object({ key: z.string().trim().min(8).max(200).optional(), from: z.string().trim().max(200) }), async ({ key, from }) => {
      const user = me();
      if (!accounts.isOwner(user.id)) throw new Error("Only the first account made on this computer can set up email.");
      if (key && !key.startsWith("re_")) throw new Error("That isn't a Resend API key. They start with re_.");
      const saved = key ?? envKey() ?? (await keys.get(RESEND_KEY));
      if (!saved) throw new Error("Paste a Resend API key, or set RESEND_API_KEY and restart SPECIALISE.");
      resend(saved, from || TEST_SENDER); // Checks the sender looks right before anything is saved.
      if (key) await keys.set(RESEND_KEY, key);
      store.saveSetting("mail-from", from || null);
      await configure();
      store.log("account", "Set up email delivery", from);
    }),
    sendTestEmail: method(none, async () => {
      const user = me();
      if (mail.kind === "outbox") throw new Error("Set up email first.");
      await mail.send(testEmail(user.email));
    }),
  };

  return { accounts, methods, me, current: (): ReturnType<typeof me> | null => { try { return me(); } catch { return null; } }, close: () => accounts.close() };
}

export type AccountApi = Awaited<ReturnType<typeof createAccounts>>;
