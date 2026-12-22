/** Sends the emails with codes in them. */
import { randomUUID } from "node:crypto";

/** Which email this is, so a relay can write it itself instead of accepting text. */
export interface EmailTemplate {
  name: "verify" | "signin" | "reset" | "already" | "notice" | "test";
  code?: string;
  device?: string;
  what?: string;
}

export interface Email {
  to: string;
  subject: string;
  text: string;
  html: string;
  template?: EmailTemplate;
}

export interface Mailer {
  /** Where mail goes, for telling the user. */
  readonly kind: "resend" | "relay" | "outbox";
  send(email: Email): Promise<void>;
}

/** Sends through Resend's API. The key never leaves this process. */
export class ResendMailer implements Mailer {
  readonly kind = "resend";
  readonly #key: string;
  readonly #from: string;
  readonly #base: string;

  constructor(options: { key: string; from: string; base?: string }) {
    if (!/<?[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}>?$/i.test(options.from)) throw new Error("The sender needs an email address, such as SPECIALISE <sign-in@example.com>.");
    this.#key = options.key;
    this.#from = options.from;
    this.#base = options.base ?? "https://api.resend.com";
  }

  async send({ to, subject, text, html }: Email): Promise<void> {
    const response = await fetch(`${this.#base}/emails`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
      headers: {
        authorization: `Bearer ${this.#key}`, "content-type": "application/json",
        // Resend sends one email per key even if a slow request is tried again.
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify({ from: this.#from, to: [to], subject, text, html }),
    }).catch((cause: unknown) => {
      throw new Error("Couldn't reach the email service. Check your connection and try again.", { cause });
    });
    if (response.ok) return;
    const body = await response.json().catch(() => ({})) as { message?: unknown };
    const why = typeof body.message === "string" ? body.message : `It answered ${response.status}.`;
    if (response.status === 401 || response.status === 403) throw new MailNotSetUp(`The email service refused the key or sender. ${why}`);
    if (response.status === 429) throw new Error("The email service is busy. Wait a minute and ask for a new code.");
    throw new Error(`The email couldn't be sent. ${why}`);
  }
}

/** The request never got an answer: no network, a timeout or a redirect. */
export class MailUnreachable extends Error {}

/** The email service turned down the key or the sender: delivery isn't set up right, whoever the email is for. */
export class MailNotSetUp extends Error {}

/**
 * Sends through SPECIALISE's own relay, so nobody needs a key. Only the
 * template's name and fields are sent; the relay writes the words.
 */
export class RelayMailer implements Mailer {
  readonly kind = "relay";
  readonly #url: string;

  constructor(options: { url: string }) {
    this.#url = options.url;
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
    if (response.ok) return;
    const body: unknown = await response.json().catch(() => null);
    const why = typeof body === "object" && body !== null && "message" in body && typeof body.message === "string" ? body.message : `It answered ${response.status}.`;
    if (response.status === 429) throw new Error("The email service is busy. Wait a minute and ask for a new code.");
    throw new Error(`The email couldn't be sent. ${why}`);
  }
}

/**
 * Keeps mail on this computer, for trying the app before email is set up and
 * for tests. `onMail` decides where it shows: the dashboard prints it in the
 * terminal that started it, never on the page.
 */
export class Outbox implements Mailer {
  readonly kind = "outbox";
  readonly sent: Email[] = [];
  readonly #onMail: (email: Email) => void;

  constructor(onMail: (email: Email) => void = () => {}) {
    this.#onMail = onMail;
  }

  async send(email: Email): Promise<void> {
    this.sent.push(email);
    this.#onMail(email);
  }
}
