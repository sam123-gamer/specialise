/** Sends the emails with codes in them. */
import { randomUUID } from "node:crypto";

export interface Email {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface Mailer {
  /** Where mail goes, for telling the user. */
  readonly kind: "resend" | "outbox";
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
    if (response.status === 401 || response.status === 403) throw new Error(`The email service refused the key or sender. ${why}`);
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
