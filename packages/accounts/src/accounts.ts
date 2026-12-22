/**
 * Accounts: sign up, confirm the email address, sign in with a password and a
 * second step, and manage what's signed in. Everything lives in one SQLite file.
 *
 * The second step is a code sent by email, or one from an authenticator app if
 * the person turned that on. Recovery codes get in when neither is to hand.
 */
import { mkdirSync, chmodSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import QRCode from "qrcode";
import type { Mailer } from "./mail.ts";
import { checkPassword, code, DECOY, digest, hashPassword, recoveryCode, same, sealCode, token } from "./secrets.ts";
import { passwordProblem } from "./rules.ts";
import * as mail from "./templates.ts";
import { matchStep, newSecret, setupLink, stepAt } from "./totp.ts";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CODE_LIFE = 10 * MINUTE;
const CODE_TRIES = 5;
const RESEND_WAIT = 30_000;
const MOST_SENDS = 5;
const SESSION_LIFE = 30 * DAY;
const SESSION_MOST = 180 * DAY;
const TRUST_LIFE = 30 * DAY;
const LOCK_AFTER = 10;
const LOCK_FOR = 15 * MINUTE;
const PER_HOUR = 10;
const RECENT_SWEEP = 1_000;
const RECENT_MOST = 10_000;

export type Purpose = "verify" | "sign-in" | "reset";

export interface User {
  id: string;
  email: string;
  name: string;
  createdAt: string;
  /** How the second step is done: a code by email, or an authenticator app. */
  secondStep: "email" | "app";
  recoveryLeft: number;
}

export interface Device {
  /** Like "Chrome on macOS". Shown in the session list and sign-in emails. */
  label: string;
}

export interface SessionInfo {
  id: string;
  label: string;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

/** What a sign-up or sign-in asks for next. */
export interface Challenge {
  challenge: string;
  purpose: Purpose;
  /** Where the code went, with most of it hidden, or "app" for an authenticator. */
  sentTo: string;
  method: "email" | "app";
}

export interface SignedIn {
  session: string;
  user: User;
  /** Set when the person asked to skip the second step on this device. */
  trusted?: string;
}

export type ErrorCode =
  | "invalid" | "wrong_code" | "expired" | "used_up" | "wait" | "locked" | "weak_password" | "signed_out" | "taken" | "mail_failed" | "second_step";

export class AccountError extends Error {
  readonly code: ErrorCode;
  readonly retryAfterSeconds: number | undefined;

  constructor(code: ErrorCode, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = "AccountError";
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const EMAIL = /^[^\s@<>()[\]\\,;:"]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;
export const tidyEmail = (email: string): string => email.trim().toLowerCase();

/** Shows enough of an address to recognise it: s•••••@example.com */
export const hideEmail = (email: string): string => {
  const [name = "", domain = ""] = email.split("@");
  return `${name.slice(0, 1)}${"•".repeat(Math.max(2, Math.min(6, name.length - 1)))}@${domain}`;
};

export interface AccountsOptions {
  database: string;
  mailer: Mailer;
  now?: () => number;
  /**
   * Gives the secret that keys stored codes (for example one held in the system keychain).
   * Without it, a secret is made and kept in the database, so a stolen database file can check guesses.
   */
  pepper?: () => string;
}

type Row = Record<string, string | number | null>;

export class Accounts {
  readonly #db: DatabaseSync;
  readonly #mailer: Mailer;
  readonly #now: () => number;
  readonly #pepper: string;
  /** The secret older databases kept inside themselves. Only read, so recovery codes made before a pepper was supplied still work. */
  readonly #legacyPepper: string | null = null;
  /** Recent attempts per email, to slow down anyone guessing or flooding an inbox. */
  readonly #recent = new Map<string, number[]>();

  constructor(options: AccountsOptions) {
    const { database } = options;
    if (database !== ":memory:") mkdirSync(dirname(database), { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(database);
    if (database !== ":memory:") chmodSync(database, 0o600);
    this.#mailer = options.mailer;
    this.#now = options.now ?? Date.now;
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password TEXT NOT NULL,
        verified_at INTEGER, created_at INTEGER NOT NULL, failures INTEGER NOT NULL DEFAULT 0, locked_until INTEGER,
        totp_secret TEXT, totp_on INTEGER NOT NULL DEFAULT 0, totp_last_step INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS challenges (
        id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id) ON DELETE CASCADE, purpose TEXT NOT NULL, method TEXT NOT NULL,
        email TEXT NOT NULL, seal TEXT, label TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        tries INTEGER NOT NULL DEFAULT 0, sends INTEGER NOT NULL DEFAULT 0, sent_at INTEGER, done INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        label TEXT NOT NULL, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS trusted (
        digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS recovery (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, seal TEXT NOT NULL, used_at INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, at INTEGER NOT NULL, what TEXT NOT NULL, label TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    `);
    const saved = this.#db.prepare("SELECT value FROM settings WHERE name = 'pepper'").get()?.value;
    if (options.pepper) {
      const given = options.pepper();
      if (typeof given !== "string" || given.length < 16) throw new Error("The code secret must be at least 16 characters.");
      this.#pepper = given;
      if (typeof saved === "string") {
        const unused = Number(this.#db.prepare("SELECT count(*) AS n FROM recovery WHERE used_at IS NULL").get()?.n ?? 0);
        // Nothing left that the old secret could check, so it needn't stay in the file.
        if (unused === 0) this.#db.prepare("DELETE FROM settings WHERE name = 'pepper'").run();
        else this.#legacyPepper = saved;
      }
    } else {
      this.#pepper = typeof saved === "string" ? saved : token();
      if (typeof saved !== "string") this.#db.prepare("INSERT INTO settings VALUES ('pepper', ?)").run(this.#pepper);
    }
  }

  get mailKind(): Mailer["kind"] {
    return this.#mailer.kind;
  }

  close(): void {
    this.#db.close();
  }

  /** How many accounts there are. The first one made on a computer owns its settings. */
  count(): number {
    return Number(this.#db.prepare("SELECT count(*) AS n FROM users WHERE verified_at IS NOT NULL").get()?.n ?? 0);
  }

  /** The first account confirmed on this computer. It looks after shared settings, such as email delivery. */
  isOwner(userId: string): boolean {
    return this.#db.prepare("SELECT id FROM users WHERE verified_at IS NOT NULL ORDER BY verified_at, created_at LIMIT 1").get()?.id === userId;
  }

  // Signing up

  async signUp(input: { email: string; name: string; password: string; device: Device }): Promise<Challenge> {
    const email = tidyEmail(input.email);
    const name = input.name.trim().slice(0, 80);
    if (!EMAIL.test(email)) throw new AccountError("invalid", "Enter an email address, such as you@example.com.");
    if (!name) throw new AccountError("invalid", "Enter your name.");
    const problem = passwordProblem(input.password, email);
    if (problem) throw new AccountError("weak_password", problem);
    this.#slowDown(email);

    const existing = this.#user(email);
    if (existing?.verified_at) {
      // Answer exactly as for a new address, so nobody can find out who has an account.
      // The owner gets told instead, and the code that never arrived never works.
      await hashPassword(input.password);
      await this.#send(mail.alreadyRegistered(email));
      return this.#challenge({ userId: null, purpose: "verify", method: "email", email, label: input.device.label, code: null });
    }
    const password = await hashPassword(input.password);
    const id = (existing?.id as string | undefined) ?? token(12);
    if (existing) this.#db.prepare("UPDATE users SET name = ?, password = ? WHERE id = ?").run(name, password, id);
    else this.#db.prepare("INSERT INTO users (id, email, name, password, created_at) VALUES (?, ?, ?, ?, ?)").run(id, email, name, password, this.#now());
    const value = code();
    const challenge = this.#challenge({ userId: id, purpose: "verify", method: "email", email, label: input.device.label, code: value });
    await this.#send(mail.verifyEmail(email, value));
    return challenge;
  }

  // Signing in

  async signIn(input: { email: string; password: string; device: Device; trusted?: string | undefined }): Promise<Challenge | SignedIn> {
    const email = tidyEmail(input.email);
    const wrong = new AccountError("invalid", "That email and password don't match. Check both, or reset your password.");
    this.#slowDown(email);
    const row = this.#user(email);
    const now = this.#now();
    const matches = await checkPassword(input.password, (row?.password as string | undefined) ?? DECOY);
    const locked = row !== undefined && typeof row.locked_until === "number" && row.locked_until > now;
    // Only someone who knows the password learns the account is locked, so a lock can't reveal that an address has an account.
    if (locked && matches) {
      throw new AccountError("locked", "Too many wrong passwords. Try again in 15 minutes, or reset your password.", Math.ceil((Number(row.locked_until) - now) / 1000));
    }
    if (!row || !matches || locked) {
      if (row && !locked) {
        const failures = Number(row.failures) + 1;
        this.#db.prepare("UPDATE users SET failures = ?, locked_until = ? WHERE id = ?")
          .run(failures >= LOCK_AFTER ? 0 : failures, failures >= LOCK_AFTER ? now + LOCK_FOR : null, row.id as string);
        if (failures >= LOCK_AFTER) this.#log(row.id as string, "Locked for 15 minutes after 10 wrong passwords", input.device.label);
      }
      throw wrong;
    }
    this.#db.prepare("UPDATE users SET failures = 0, locked_until = NULL WHERE id = ?").run(row.id as string);
    const id = row.id as string;

    if (!row.verified_at) {
      const value = code();
      const challenge = this.#challenge({ userId: id, purpose: "verify", method: "email", email, label: input.device.label, code: value });
      await this.#send(mail.verifyEmail(email, value));
      return challenge;
    }
    if (input.trusted && this.#isTrusted(id, input.trusted)) return this.#startSession(id, input.device.label, "Signed in on a trusted device");
    if (row.totp_on) return this.#challenge({ userId: id, purpose: "sign-in", method: "app", email, label: input.device.label, code: null });
    const value = code();
    const challenge = this.#challenge({ userId: id, purpose: "sign-in", method: "email", email, label: input.device.label, code: value });
    await this.#send(mail.signInCode(email, value, input.device.label));
    return challenge;
  }

  /** For someone using an authenticator app who doesn't have it to hand. */
  async emailInstead(challengeId: string): Promise<Challenge> {
    const row = this.#openChallenge(challengeId);
    if (row.purpose !== "sign-in" || row.method !== "app") throw new AccountError("invalid", "This code already goes by email.");
    const value = code();
    this.#db.prepare("UPDATE challenges SET method = 'email', seal = ?, sends = sends + 1, sent_at = ?, expires_at = ? WHERE id = ?")
      .run(sealCode(this.#pepper, "sign-in", value), this.#now(), this.#now() + CODE_LIFE, challengeId);
    await this.#send(mail.signInCode(row.email as string, value, row.label as string));
    return this.#describe({ ...row, method: "email" });
  }

  /**
   * Sends a fresh code, after a short wait, a few times at most. Wrong tries
   * still count, so asking again doesn't buy more guesses.
   */
  async resend(challengeId: string): Promise<Challenge> {
    const row = this.#openChallenge(challengeId);
    if (row.method !== "email") throw new AccountError("invalid", "Use the code from your authenticator app.");
    const waited = this.#now() - Number(row.sent_at ?? 0);
    if (waited < RESEND_WAIT) throw new AccountError("wait", "A code was just sent. Check your inbox and spam, then try again.", Math.ceil((RESEND_WAIT - waited) / 1000));
    if (Number(row.sends) >= MOST_SENDS) throw new AccountError("used_up", "That's the most codes we can send for this attempt. Start again.");
    const value = code();
    const purpose = row.purpose as Purpose;
    // A decoy stays a decoy: the address's owner already has an account.
    const seal = row.user_id === null ? null : sealCode(this.#pepper, purpose, value);
    this.#db.prepare("UPDATE challenges SET seal = ?, sends = sends + 1, sent_at = ?, expires_at = ? WHERE id = ?")
      .run(seal, this.#now(), this.#now() + CODE_LIFE, challengeId);
    const email = row.email as string;
    if (row.user_id !== null) {
      await this.#send(purpose === "verify" ? mail.verifyEmail(email, value) : purpose === "reset" ? mail.resetCode(email, value) : mail.signInCode(email, value, row.label as string));
    }
    return this.#describe(row);
  }

  /** Checks a code. A recovery code works in place of a sign-in code. */
  async verify(input: { challenge: string; code: string; trustDevice?: boolean; device: Device }): Promise<SignedIn> {
    const row = this.#openChallenge(input.challenge);
    const purpose = row.purpose as Purpose;
    if (purpose === "reset") throw new AccountError("invalid", "Use this code on the reset screen.");
    const given = input.code.trim().toLowerCase().replace(/\s+/g, "");
    const userId = row.user_id as string | null;
    const accepted = userId !== null && (this.#codeMatches(row, given) || (purpose === "sign-in" && this.#useRecovery(userId, given)));
    if (!accepted) this.#wrongCode(row);
    this.#db.prepare("UPDATE challenges SET done = 1 WHERE id = ?").run(input.challenge);
    const id = userId as string;
    if (purpose === "verify") {
      this.#db.prepare("UPDATE users SET verified_at = ? WHERE id = ? AND verified_at IS NULL").run(this.#now(), id);
      // Any other half-finished sign-up for this address stops working.
      this.#db.prepare("UPDATE challenges SET done = 1 WHERE user_id = ? AND purpose = 'verify'").run(id);
    }
    const signedIn = this.#startSession(id, input.device.label, purpose === "verify" ? "Confirmed email and signed in" : "Signed in");
    if (!input.trustDevice) return signedIn;
    const trusted = token();
    this.#db.prepare("INSERT INTO trusted VALUES (?, ?, ?)").run(digest(trusted), id, this.#now() + TRUST_LIFE);
    return { ...signedIn, trusted };
  }

  // Forgotten passwords

  async requestReset(input: { email: string; device: Device }): Promise<Challenge> {
    const email = tidyEmail(input.email);
    if (!EMAIL.test(email)) throw new AccountError("invalid", "Enter the email address you signed up with.");
    this.#slowDown(email);
    const row = this.#user(email);
    if (!row?.verified_at) return this.#challenge({ userId: null, purpose: "reset", method: "email", email, label: input.device.label, code: null });
    const value = code();
    const challenge = this.#challenge({ userId: row.id as string, purpose: "reset", method: "email", email, label: input.device.label, code: value });
    // Not awaited: an unknown address sends nothing, so waiting would show which addresses have accounts.
    void this.#send(mail.resetCode(email, value)).catch(() => {});
    return challenge;
  }

  /**
   * Sets a new password. With an authenticator app on, a code from it (or a recovery code) must come
   * as `second` too; without it this throws "second_step" and the emailed code stays good for a retry.
   */
  async resetPassword(input: { challenge: string; code: string; password: string; second?: string | undefined; device: Device }): Promise<SignedIn> {
    const row = this.#openChallenge(input.challenge);
    if (row.purpose !== "reset") throw new AccountError("invalid", "This code isn't for resetting a password.");
    const problem = passwordProblem(input.password, row.email as string);
    if (problem) throw new AccountError("weak_password", problem);
    if (row.user_id === null || !this.#codeMatches(row, input.code.trim())) this.#wrongCode(row);
    const id = row.user_id as string;
    if (this.#db.prepare("SELECT totp_on FROM users WHERE id = ?").get(id)?.totp_on) {
      const second = (input.second ?? "").trim().toLowerCase().replace(/\s+/g, "");
      if (!second) throw new AccountError("second_step", "Enter a code from your authenticator app, or a recovery code.");
      if (!this.#codeMatches({ ...row, method: "app" }, second) && !this.#useRecovery(id, second)) this.#wrongCode(row);
    }
    this.#db.prepare("UPDATE challenges SET done = 1 WHERE user_id = ?").run(id);
    this.#db.prepare("UPDATE users SET password = ?, failures = 0, locked_until = NULL WHERE id = ?").run(await hashPassword(input.password), id);
    // Whoever knew the old password is signed out, trusted devices included.
    this.#db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
    this.#db.prepare("DELETE FROM trusted WHERE user_id = ?").run(id);
    this.#log(id, "Reset the password", input.device.label);
    await this.#send(mail.securityNotice(row.email as string, "Your password was changed")).catch(() => {});
    return this.#startSession(id, input.device.label, "Signed in after a reset");
  }

  // Sessions

  /** The person a session belongs to, or null if it's ended. Keeps active sessions going. */
  session(sessionToken: string): User | null {
    const row = this.#db.prepare("SELECT * FROM sessions WHERE digest = ?").get(digest(sessionToken)) as Row | undefined;
    const now = this.#now();
    if (!row || Number(row.expires_at) <= now) return null;
    if (now - Number(row.seen_at) > MINUTE) {
      const expires = Math.min(now + SESSION_LIFE, Number(row.created_at) + SESSION_MOST);
      this.#db.prepare("UPDATE sessions SET seen_at = ?, expires_at = ? WHERE id = ?").run(now, expires, row.id as string);
    }
    return this.#public(row.user_id as string);
  }

  signOut(sessionToken: string): void {
    this.#db.prepare("DELETE FROM sessions WHERE digest = ?").run(digest(sessionToken));
  }

  sessions(sessionToken: string): SessionInfo[] {
    const mine = this.#mine(sessionToken);
    return (this.#db.prepare("SELECT * FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY seen_at DESC").all(mine.user_id as string, this.#now()) as Row[])
      .map((row) => ({
        id: row.id as string, label: row.label as string, current: row.id === mine.id,
        createdAt: new Date(Number(row.created_at)).toISOString(), lastSeenAt: new Date(Number(row.seen_at)).toISOString(),
      }));
  }

  endSession(sessionToken: string, sessionId: string): void {
    const mine = this.#mine(sessionToken);
    const { changes } = this.#db.prepare("DELETE FROM sessions WHERE id = ? AND user_id = ?").run(sessionId, mine.user_id as string);
    if (Number(changes) > 0) this.#log(mine.user_id as string, "Signed out another device", mine.label as string);
  }

  /** Changes the name shown in the app and in emails. */
  rename(sessionToken: string, name: string): User {
    const mine = this.#mine(sessionToken);
    const tidy = name.trim().slice(0, 80);
    if (!tidy) throw new AccountError("invalid", "Enter your name.");
    this.#db.prepare("UPDATE users SET name = ? WHERE id = ?").run(tidy, mine.user_id as string);
    return this.#public(mine.user_id as string);
  }

  /** Signs out every other device, and forgets trusted ones. */
  endOthers(sessionToken: string): number {
    const mine = this.#mine(sessionToken);
    const { changes } = this.#db.prepare("DELETE FROM sessions WHERE user_id = ? AND id != ?").run(mine.user_id as string, mine.id as string);
    this.#db.prepare("DELETE FROM trusted WHERE user_id = ?").run(mine.user_id as string);
    this.#log(mine.user_id as string, "Signed out everywhere else", mine.label as string);
    return Number(changes);
  }

  activity(sessionToken: string): { at: string; what: string; label: string }[] {
    const mine = this.#mine(sessionToken);
    return (this.#db.prepare("SELECT at, what, label FROM events WHERE user_id = ? ORDER BY id DESC LIMIT 50").all(mine.user_id as string) as Row[])
      .map((row) => ({ at: new Date(Number(row.at)).toISOString(), what: row.what as string, label: row.label as string }));
  }

  // Account settings, which ask for the password again

  async changePassword(sessionToken: string, current: string, next: string): Promise<void> {
    const { user, row } = await this.#confirm(sessionToken, current);
    const problem = passwordProblem(next, user.email);
    if (problem) throw new AccountError("weak_password", problem);
    this.#db.prepare("UPDATE users SET password = ? WHERE id = ?").run(await hashPassword(next), user.id);
    this.#db.prepare("DELETE FROM sessions WHERE user_id = ? AND digest != ?").run(user.id, digest(sessionToken));
    this.#db.prepare("DELETE FROM trusted WHERE user_id = ?").run(user.id);
    this.#log(user.id, "Changed the password", row.label as string);
    await this.#send(mail.securityNotice(user.email, "Your password was changed")).catch(() => {});
  }

  /** Starts setting up an authenticator app. Nothing changes until a code from it is confirmed. */
  async startApp(sessionToken: string): Promise<{ secret: string; link: string; qr: string }> {
    const mine = this.#mine(sessionToken);
    const user = this.#public(mine.user_id as string);
    if (user.secondStep === "app") throw new AccountError("invalid", "An authenticator app is already on. Turn it off first to set up a different one.");
    const secret = newSecret();
    this.#db.prepare("UPDATE users SET totp_secret = ? WHERE id = ? AND totp_on = 0").run(secret, user.id);
    const link = setupLink(secret, user.email);
    const qr = await QRCode.toString(link, { type: "svg", margin: 1, errorCorrectionLevel: "M" });
    return { secret, link, qr };
  }

  /** Turns the app on once it has produced a correct code. Returns new recovery codes, shown once. */
  confirmApp(sessionToken: string, given: string): string[] {
    const mine = this.#mine(sessionToken);
    const row = this.#db.prepare("SELECT totp_secret, totp_on FROM users WHERE id = ?").get(mine.user_id as string) as Row;
    if (row.totp_on) throw new AccountError("invalid", "An authenticator app is already on.");
    if (typeof row.totp_secret !== "string") throw new AccountError("expired", "Start the setup again.");
    const step = matchStep(row.totp_secret, given.trim(), this.#now());
    if (step === null) throw new AccountError("wrong_code", "That code didn't match. Check the time on your phone is set automatically, then try the newest code.");
    this.#db.prepare("UPDATE users SET totp_on = 1, totp_last_step = ? WHERE id = ?").run(step, mine.user_id as string);
    this.#log(mine.user_id as string, "Turned on an authenticator app", mine.label as string);
    return this.#newRecovery(mine.user_id as string);
  }

  async turnOffApp(sessionToken: string, password: string): Promise<void> {
    const { user, row } = await this.#confirm(sessionToken, password);
    this.#db.prepare("UPDATE users SET totp_on = 0, totp_secret = NULL, totp_last_step = NULL WHERE id = ?").run(user.id);
    this.#db.prepare("DELETE FROM recovery WHERE user_id = ?").run(user.id);
    this.#log(user.id, "Turned off the authenticator app", row.label as string);
    await this.#send(mail.securityNotice(user.email, "Your authenticator app was turned off")).catch(() => {});
  }

  async newRecoveryCodes(sessionToken: string, password: string): Promise<string[]> {
    const { user, row } = await this.#confirm(sessionToken, password);
    this.#log(user.id, "Made new recovery codes", row.label as string);
    return this.#newRecovery(user.id);
  }

  async deleteAccount(sessionToken: string, password: string): Promise<void> {
    const { user } = await this.#confirm(sessionToken, password);
    this.#db.prepare("DELETE FROM users WHERE id = ?").run(user.id);
    this.#db.prepare("DELETE FROM events WHERE user_id = ?").run(user.id);
    await this.#send(mail.securityNotice(user.email, "Your account was deleted")).catch(() => {});
  }

  // Inside

  #user(email: string): Row | undefined {
    return this.#db.prepare("SELECT * FROM users WHERE email = ?").get(email) as Row | undefined;
  }

  #public(id: string): User {
    const row = this.#db.prepare("SELECT * FROM users WHERE id = ?").get(id) as Row | undefined;
    if (!row) throw new AccountError("signed_out", "That account no longer exists.");
    const left = Number(this.#db.prepare("SELECT count(*) AS n FROM recovery WHERE user_id = ? AND used_at IS NULL").get(id)?.n ?? 0);
    return {
      id, email: row.email as string, name: row.name as string, createdAt: new Date(Number(row.created_at)).toISOString(),
      secondStep: row.totp_on ? "app" : "email", recoveryLeft: left,
    };
  }

  #mine(sessionToken: string): Row {
    const row = this.#db.prepare("SELECT * FROM sessions WHERE digest = ? AND expires_at > ?").get(digest(sessionToken), this.#now()) as Row | undefined;
    if (!row) throw new AccountError("signed_out", "You've been signed out. Sign in again.");
    return row;
  }

  async #confirm(sessionToken: string, password: string): Promise<{ user: User; row: Row }> {
    const row = this.#mine(sessionToken);
    const account = this.#db.prepare("SELECT password, failures, locked_until FROM users WHERE id = ?").get(row.user_id as string) as Row;
    const now = this.#now();
    if (typeof account.locked_until === "number" && account.locked_until > now) {
      throw new AccountError("locked", "Too many wrong passwords. Try again in 15 minutes, or reset your password.", Math.ceil((account.locked_until - now) / 1000));
    }
    if (!(await checkPassword(password, account.password as string))) {
      const failures = Number(account.failures) + 1;
      this.#db.prepare("UPDATE users SET failures = ?, locked_until = ? WHERE id = ?")
        .run(failures >= LOCK_AFTER ? 0 : failures, failures >= LOCK_AFTER ? now + LOCK_FOR : null, row.user_id as string);
      if (failures >= LOCK_AFTER) this.#log(row.user_id as string, "Locked for 15 minutes after 10 wrong passwords", row.label as string);
      throw new AccountError("invalid", "That password isn't right.");
    }
    this.#db.prepare("UPDATE users SET failures = 0 WHERE id = ?").run(row.user_id as string);
    return { user: this.#public(row.user_id as string), row };
  }

  #challenge(input: { userId: string | null; purpose: Purpose; method: "email" | "app"; email: string; label: string; code: string | null }): Challenge {
    const id = token(18);
    const now = this.#now();
    const seal = input.code === null ? null : sealCode(this.#pepper, input.purpose, input.code);
    this.#db.prepare(`INSERT INTO challenges (id, user_id, purpose, method, email, seal, label, created_at, expires_at, sends, sent_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, input.userId, input.purpose, input.method, input.email, seal, input.label.slice(0, 120), now, now + CODE_LIFE,
        input.method === "email" ? 1 : 0, input.method === "email" ? now : null);
    // Old, finished attempts aren't needed.
    this.#db.prepare("DELETE FROM challenges WHERE expires_at < ?").run(now - DAY);
    return this.#describe({ id, purpose: input.purpose, method: input.method, email: input.email });
  }

  #describe(row: Row): Challenge {
    const method = row.method as "email" | "app";
    return { challenge: row.id as string, purpose: row.purpose as Purpose, method, sentTo: method === "app" ? "app" : hideEmail(row.email as string) };
  }

  #openChallenge(id: string): Row {
    const row = this.#db.prepare("SELECT * FROM challenges WHERE id = ?").get(id) as Row | undefined;
    if (!row || row.done) throw new AccountError("expired", "This attempt has ended. Start again.");
    if (Number(row.expires_at) <= this.#now()) throw new AccountError("expired", "That code has expired. Ask for a new one.");
    if (Number(row.tries) >= CODE_TRIES) throw new AccountError("used_up", "Too many wrong codes. Start again to get a new one.");
    return row;
  }

  #codeMatches(row: Row, given: string): boolean {
    if (!/^\d{6}$/.test(given)) return false;
    if (row.method === "app") {
      const user = this.#db.prepare("SELECT totp_secret, totp_last_step FROM users WHERE id = ?").get(row.user_id as string) as Row;
      if (typeof user.totp_secret !== "string") return false;
      const step = matchStep(user.totp_secret, given, this.#now());
      // Each app code works once, even within its 30 seconds.
      if (step === null || step <= Number(user.totp_last_step ?? -1)) return false;
      this.#db.prepare("UPDATE users SET totp_last_step = ? WHERE id = ?").run(step, row.user_id as string);
      return true;
    }
    return typeof row.seal === "string" && same(row.seal, sealCode(this.#pepper, row.purpose as string, given));
  }

  #wrongCode(row: Row): never {
    this.#db.prepare("UPDATE challenges SET tries = tries + 1 WHERE id = ?").run(row.id as string);
    const left = CODE_TRIES - Number(row.tries) - 1;
    if (left <= 0) throw new AccountError("used_up", "Too many wrong codes. Start again to get a new one.");
    throw new AccountError("wrong_code", `That code isn't right. ${left} ${left === 1 ? "try" : "tries"} left.`);
  }

  #useRecovery(userId: string, given: string): boolean {
    if (!/^[a-z0-9]{5}-[a-z0-9]{5}$/.test(given)) return false;
    const use = this.#db.prepare("UPDATE recovery SET used_at = ? WHERE user_id = ? AND seal = ? AND used_at IS NULL");
    let changes = Number(use.run(this.#now(), userId, sealCode(this.#pepper, "recovery", given)).changes);
    if (changes === 0 && this.#legacyPepper) changes = Number(use.run(this.#now(), userId, sealCode(this.#legacyPepper, "recovery", given)).changes);
    if (changes === 0) return false;
    this.#log(userId, "Used a recovery code", "");
    return true;
  }

  #newRecovery(userId: string): string[] {
    const codes = Array.from({ length: 10 }, recoveryCode);
    this.#db.prepare("DELETE FROM recovery WHERE user_id = ?").run(userId);
    const insert = this.#db.prepare("INSERT INTO recovery (user_id, seal) VALUES (?, ?)");
    for (const value of codes) insert.run(userId, sealCode(this.#pepper, "recovery", value));
    return codes;
  }

  #isTrusted(userId: string, trusted: string): boolean {
    const row = this.#db.prepare("SELECT user_id, expires_at FROM trusted WHERE digest = ?").get(digest(trusted)) as Row | undefined;
    return row?.user_id === userId && Number(row.expires_at) > this.#now();
  }

  #startSession(userId: string, label: string, what: string): SignedIn {
    const value = token();
    const now = this.#now();
    this.#db.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?)").run(token(9), digest(value), userId, label.slice(0, 120), now, now, now + SESSION_LIFE);
    this.#log(userId, what, label);
    return { session: value, user: this.#public(userId) };
  }

  #log(userId: string, what: string, label: string): void {
    this.#db.prepare("INSERT INTO events (user_id, at, what, label) VALUES (?, ?, ?, ?)").run(userId, this.#now(), what, label.slice(0, 120));
  }

  /** Allows a few tries per address each hour, so nobody can flood an inbox or guess at speed. */
  #slowDown(email: string): void {
    const now = this.#now();
    const recent = (this.#recent.get(email) ?? []).filter((at) => now - at < 60 * MINUTE);
    if (recent.length >= PER_HOUR) {
      const wait = Math.ceil((60 * MINUTE - (now - (recent[0] as number))) / 1000);
      throw new AccountError("wait", `Too many tries for this email. Try again in ${Math.ceil(wait / 60)} minutes.`, wait);
    }
    recent.push(now);
    this.#recent.set(email, recent);
    if (this.#recent.size > RECENT_SWEEP) {
      for (const [key, times] of this.#recent) if (now - (times.at(-1) as number) >= 60 * MINUTE) this.#recent.delete(key);
      // Still too many: drop the oldest, so a flood of made-up addresses can't grow this without end.
      for (const key of this.#recent.keys()) {
        if (this.#recent.size <= RECENT_MOST) break;
        this.#recent.delete(key);
      }
    }
  }

  async #send(email: Parameters<Mailer["send"]>[0]): Promise<void> {
    try {
      await this.#mailer.send(email);
    } catch (error) {
      throw new AccountError("mail_failed", error instanceof Error ? error.message : "The email couldn't be sent.");
    }
  }
}

export { stepAt };
export { passwordProblem, passwordRules, type PasswordRule } from "./rules.ts";
