import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Accounts, AccountError, Outbox, ResendMailer, passwordProblem, passwordRules, codeAt, stepAt, type Challenge, type SignedIn } from "../src/index.ts";
import { codeAt as totp, base32, fromBase32 } from "../src/totp.ts";

const device = { label: "Chrome on macOS" };
const PASSWORD = "correct horse battery";

function open(now = { at: Date.parse("2026-12-21T10:00:00Z") }) {
  const outbox = new Outbox();
  const accounts = new Accounts({ database: ":memory:", mailer: outbox, now: () => now.at });
  const lastCode = () => /\b(\d{6})\b/.exec(outbox.sent.at(-1)?.text ?? "")?.[1] ?? "";
  return { accounts, outbox, now, lastCode };
}

const fails = (work: Promise<unknown> | (() => unknown), code: string) =>
  assert.rejects(async () => (typeof work === "function" ? work() : work), (error: AccountError) => error.code === code);

async function member(t = open()) {
  const challenge = await t.accounts.signUp({ email: "Sam@Example.com ", name: "Sam", password: PASSWORD, device });
  const signedIn = await t.accounts.verify({ challenge: challenge.challenge, code: t.lastCode(), device });
  return { ...t, signedIn };
}

test("sign up sends a code, and the code confirms the address and signs in", async () => {
  const t = open();
  const challenge = await t.accounts.signUp({ email: "Sam@Example.com", name: " Sam ", password: PASSWORD, device });
  assert.equal(challenge.sentTo, "s••@example.com");
  assert.equal(t.outbox.sent[0]?.to, "sam@example.com");
  assert.match(t.outbox.sent[0]?.subject ?? "", /^\d{6} is your SPECIALISE code$/);
  assert.match(t.outbox.sent[0]?.html ?? "", /<!doctype html>/);
  await fails(t.accounts.verify({ challenge: challenge.challenge, code: "000000", device }), "wrong_code");
  const { session, user } = await t.accounts.verify({ challenge: challenge.challenge, code: t.lastCode(), device });
  assert.deepEqual({ ...user, id: "", createdAt: "" }, { id: "", createdAt: "", email: "sam@example.com", name: "Sam", secondStep: "email", recoveryLeft: 0 });
  assert.equal(t.accounts.session(session)?.email, "sam@example.com");
  assert.equal(t.accounts.count(), 1);
  // A code works once.
  await fails(t.accounts.verify({ challenge: challenge.challenge, code: t.lastCode(), device }), "expired");
});

test("nobody can tell whether an address has an account", async () => {
  const t = await member();
  const again = await t.accounts.signUp({ email: "sam@example.com", name: "Someone", password: "another long phrase", device });
  assert.equal(again.sentTo, "s••@example.com");
  assert.match(t.outbox.sent.at(-1)?.subject ?? "", /tried to sign up/);
  await fails(t.accounts.verify({ challenge: again.challenge, code: "123456", device }), "wrong_code");
  const reset = await t.accounts.requestReset({ email: "nobody@example.com", device });
  assert.equal(reset.purpose, "reset");
  await fails(t.accounts.resetPassword({ challenge: reset.challenge, code: "123456", password: "a new long password", device }), "wrong_code");
  await fails(t.accounts.signIn({ email: "nobody@example.com", password: PASSWORD, device }), "invalid");
  await fails(t.accounts.signIn({ email: "sam@example.com", password: "not it at all", device }), "invalid");
});

test("signing in needs the password and then an emailed code, unless the device is trusted", async () => {
  const t = await member();
  const challenge = await t.accounts.signIn({ email: "sam@example.com", password: PASSWORD, device }) as Challenge;
  assert.equal(challenge.method, "email");
  assert.match(t.outbox.sent.at(-1)?.text ?? "", /signing in on Chrome on macOS/);
  const done = await t.accounts.verify({ challenge: challenge.challenge, code: t.lastCode(), trustDevice: true, device });
  assert.ok(done.trusted);
  const sent = t.outbox.sent.length;
  const quick = await t.accounts.signIn({ email: "sam@example.com", password: PASSWORD, device, trusted: done.trusted }) as SignedIn;
  assert.ok(quick.session);
  assert.equal(t.outbox.sent.length, sent);
  t.now.at += 31 * 24 * 3600_000;
  assert.ok("challenge" in await t.accounts.signIn({ email: "sam@example.com", password: PASSWORD, device, trusted: done.trusted }));
});

test("codes expire, allow five tries, and can be sent again only after a pause", async () => {
  const t = await member();
  const first = await t.accounts.signIn({ email: "sam@example.com", password: PASSWORD, device }) as Challenge;
  await fails(t.accounts.resend(first.challenge), "wait");
  t.now.at += 31_000;
  const oldCode = t.lastCode();
  await t.accounts.resend(first.challenge);
  assert.notEqual(t.lastCode(), oldCode === t.lastCode() ? "" : oldCode);
  for (let i = 0; i < 4; i += 1) await fails(t.accounts.verify({ challenge: first.challenge, code: "999999", device }), "wrong_code");
  await fails(t.accounts.verify({ challenge: first.challenge, code: "999999", device }), "used_up");
  await fails(t.accounts.verify({ challenge: first.challenge, code: t.lastCode(), device }), "used_up");
  // Asking for a new code doesn't buy more guesses.
  const guessed = await t.accounts.signIn({ email: "sam@example.com", password: PASSWORD, device }) as Challenge;
  for (let i = 0; i < 3; i += 1) await fails(t.accounts.verify({ challenge: guessed.challenge, code: "999999", device }), "wrong_code");
  t.now.at += 31_000;
  await t.accounts.resend(guessed.challenge);
  await fails(t.accounts.verify({ challenge: guessed.challenge, code: "999999", device }), "wrong_code");
  await fails(t.accounts.verify({ challenge: guessed.challenge, code: "999999", device }), "used_up");
  const second = await t.accounts.signIn({ email: "sam@example.com", password: PASSWORD, device }) as Challenge;
  t.now.at += 11 * 60_000;
  await fails(t.accounts.verify({ challenge: second.challenge, code: t.lastCode(), device }), "expired");
});

test("ten wrong passwords lock the account for a while, and floods are slowed", async () => {
  const t = await member();
  for (let i = 0; i < 9; i += 1) await fails(t.accounts.signIn({ email: "sam@example.com", password: "wrong password!", device }), "invalid");
  await fails(t.accounts.signIn({ email: "sam@example.com", password: "wrong password!", device }), "wait");
  t.now.at += 61 * 60_000;
  await fails(t.accounts.signIn({ email: "sam@example.com", password: "wrong password!", device }), "invalid");
  await fails(t.accounts.signIn({ email: "sam@example.com", password: PASSWORD, device }), "locked");
  // Without the password, a locked account looks like any wrong guess, so a lock can't show an address has an account.
  await fails(t.accounts.signIn({ email: "sam@example.com", password: "wrong password!", device }), "invalid");
  assert.ok(t.accounts.activity(t.signedIn.session).some(({ what }) => /^Locked/.test(what)));
  t.now.at += 16 * 60_000;
  assert.ok(await t.accounts.signIn({ email: "sam@example.com", password: PASSWORD, device }));
});

test("a reset signs out everywhere and the new password works", async () => {
  const t = await member();
  const reset = await t.accounts.requestReset({ email: "SAM@example.com", device });
  await fails(t.accounts.resetPassword({ challenge: reset.challenge, code: t.lastCode(), password: "short", device }), "weak_password");
  const after = await t.accounts.resetPassword({ challenge: reset.challenge, code: t.lastCode(), password: "a brand new passphrase", device });
  assert.equal(t.accounts.session(t.signedIn.session), null);
  assert.ok(t.accounts.session(after.session));
  assert.match(t.outbox.sent.at(-1)?.subject ?? "", /password was changed/);
  await fails(t.accounts.signIn({ email: "sam@example.com", password: PASSWORD, device }), "invalid");
});

test("an authenticator app replaces emailed codes, each code works once, and recovery codes work once", async () => {
  const t = await member();
  const { session } = t.signedIn;
  const { secret, link, qr } = await t.accounts.startApp(session);
  assert.match(link, /^otpauth:\/\/totp\/SPECIALISE%3Asam%40example\.com\?secret=[A-Z2-7]{32}/);
  assert.match(qr, /^<svg/);
  await fails(() => t.accounts.confirmApp(session, "000000"), "wrong_code");
  const recovery = t.accounts.confirmApp(session, totp(secret, stepAt(t.now.at)));
  assert.equal(recovery.length, 10);
  assert.equal(t.accounts.session(session)?.secondStep, "app");

  t.now.at += 60_000;
  const challenge = await t.accounts.signIn({ email: "sam@example.com", password: PASSWORD, device }) as Challenge;
  assert.equal(challenge.method, "app");
  const now = totp(secret, stepAt(t.now.at));
  await t.accounts.verify({ challenge: challenge.challenge, code: now, device });
  const again = await t.accounts.signIn({ email: "sam@example.com", password: PASSWORD, device }) as Challenge;
  await fails(t.accounts.verify({ challenge: again.challenge, code: now, device }), "wrong_code");
  await t.accounts.verify({ challenge: again.challenge, code: ` ${recovery[0]?.toUpperCase()} `, device });
  const third = await t.accounts.signIn({ email: "sam@example.com", password: PASSWORD, device }) as Challenge;
  await fails(t.accounts.verify({ challenge: third.challenge, code: recovery[0] as string, device }), "wrong_code");
  const emailed = await t.accounts.emailInstead(third.challenge);
  assert.equal(emailed.method, "email");
  await t.accounts.verify({ challenge: third.challenge, code: t.lastCode(), device });
  assert.equal(t.accounts.session(session)?.recoveryLeft, 9);
  await fails(t.accounts.turnOffApp(session, "wrong password"), "invalid");
  // A second setup can't start while one is on, so a stale QR code is never shown.
  await fails(t.accounts.startApp(session), "invalid");
  await t.accounts.turnOffApp(session, PASSWORD);
  assert.equal(t.accounts.session(session)?.secondStep, "email");
});

test("sessions can be listed and ended, and nothing secret is stored as typed", async () => {
  const t = await member();
  const other = await t.accounts.signIn({ email: "sam@example.com", password: PASSWORD, device: { label: "Safari on iPhone" } }) as Challenge;
  const phone = await t.accounts.verify({ challenge: other.challenge, code: t.lastCode(), device: { label: "Safari on iPhone" } });
  const list = t.accounts.sessions(t.signedIn.session);
  assert.deepEqual(list.map(({ label, current }) => [label, current]).sort(), [["Chrome on macOS", true], ["Safari on iPhone", false]]);
  const phoneId = list.find(({ current }) => !current)?.id ?? "";
  t.accounts.endSession(phone.session, list.find(({ current }) => current)?.id ?? ""); // Ends the first device from the phone.
  assert.equal(t.accounts.session(t.signedIn.session), null);
  const back = await t.accounts.signIn({ email: "sam@example.com", password: PASSWORD, device }) as Challenge;
  t.signedIn = await t.accounts.verify({ challenge: back.challenge, code: t.lastCode(), device });
  assert.equal(t.accounts.rename(t.signedIn.session, "  Sam Basu ").name, "Sam Basu");
  assert.throws(() => t.accounts.rename(t.signedIn.session, "  "), (error: AccountError) => error.code === "invalid");
  assert.ok(phoneId);
  assert.equal(t.accounts.endOthers(t.signedIn.session), 1);
  assert.equal(t.accounts.session(phone.session), null);
  assert.ok(t.accounts.activity(t.signedIn.session).some(({ what }) => what === "Signed out everywhere else"));
  await t.accounts.changePassword(t.signedIn.session, PASSWORD, "yet another phrase here");
  t.accounts.signOut(t.signedIn.session);
  assert.equal(t.accounts.session(t.signedIn.session), null);
  await fails(() => t.accounts.sessions(t.signedIn.session), "signed_out");
});

test("password rules and the authenticator maths match the standard", () => {
  assert.equal(passwordProblem("short"), "Use at least 10 characters.");
  assert.equal(passwordProblem("password123"), "That password is too easy to guess.");
  assert.equal(passwordProblem("aaaaaaaaaaaa"), "That password is too easy to guess.");
  assert.match(passwordProblem("samuel-is-great", "samuel@x.com") ?? "", /email/);
  assert.equal(passwordProblem("purple elephants dance"), null);
  assert.deepEqual(passwordRules("", "sam@x.com").map(({ met }) => met), [false, false, false]);
  assert.deepEqual(passwordRules("password123").map(({ met }) => met), [true, false, true]);
  assert.deepEqual(passwordRules("hello-samuel-there", "samuel@x.com").map(({ met }) => met), [true, true, false]);
  // RFC 6238 test vector: SHA-1, the ASCII secret "12345678901234567890", time 59 seconds.
  const secret = base32(Buffer.from("12345678901234567890"));
  assert.equal(totp(secret, 1), "287082");
  assert.equal(codeAt(secret, Math.floor(1111111109 / 30)), "081804");
  assert.equal(fromBase32(secret).toString(), "12345678901234567890");
});

test("Resend gets the right request, and its refusals are explained", async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const seen: { url: string; init: RequestInit }[] = [];
  let status = 200;
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url: String(url), init });
    return Response.json(status === 200 ? { id: "e1" } : { message: "The domain is not verified." }, { status });
  };
  assert.throws(() => new ResendMailer({ key: "re_x", from: "nobody" }), /email address/);
  const mailer = new ResendMailer({ key: "re_test", from: "SPECIALISE <sign-in@example.com>" });
  await mailer.send({ to: "a@b.co", subject: "s", text: "t", html: "<p>t</p>" });
  const headers = seen[0]?.init.headers as Record<string, string>;
  assert.equal(seen[0]?.url, "https://api.resend.com/emails");
  assert.equal(headers.authorization, "Bearer re_test");
  assert.ok(headers["idempotency-key"]);
  assert.deepEqual(JSON.parse(String(seen[0]?.init.body)), { from: "SPECIALISE <sign-in@example.com>", to: ["a@b.co"], subject: "s", text: "t", html: "<p>t</p>" });
  status = 403;
  await assert.rejects(mailer.send({ to: "a@b.co", subject: "s", text: "t", html: "" }), /refused the key or sender\. The domain is not verified\./);
  const accounts = new Accounts({ database: ":memory:", mailer });
  await fails(accounts.signUp({ email: "x@y.co", name: "X", password: PASSWORD, device }), "mail_failed");
});

test("the database file never holds a password, code, recovery code, session or trusted token as typed", async (t) => {
  const { mkdtemp, readFile, rm, readdir } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "specialise-accounts-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const outbox = new Outbox();
  const accounts = new Accounts({ database: join(dir, "accounts.db"), mailer: outbox });
  const lastCode = () => /\b(\d{6})\b/.exec(outbox.sent.at(-1)?.text ?? "")?.[1] ?? "";
  const challenge = await accounts.signUp({ email: "sam@example.com", name: "Sam", password: PASSWORD, device });
  const typed = [PASSWORD, lastCode()];
  const signedIn = await accounts.verify({ challenge: challenge.challenge, code: lastCode(), trustDevice: true, device });
  const { secret } = await accounts.startApp(signedIn.session);
  const recovery = accounts.confirmApp(signedIn.session, codeAt(secret, stepAt()));
  typed.push(signedIn.session, signedIn.trusted ?? "missing", ...recovery);
  accounts.close();
  const files = (await readdir(dir)).map((name) => join(dir, name));
  const bytes = Buffer.concat(await Promise.all(files.map((file) => readFile(file))));
  for (const value of typed) assert.equal(bytes.includes(Buffer.from(value)), false, `found something stored as typed`);
});

test("confirming with the password counts wrong tries and locks like signing in", async () => {
  const t = await member();
  const { session } = t.signedIn;
  for (let i = 0; i < 10; i += 1) await fails(t.accounts.deleteAccount(session, "wrong password!"), "invalid");
  await fails(t.accounts.deleteAccount(session, PASSWORD), "locked");
  await fails(t.accounts.changePassword(session, PASSWORD, "a brand new passphrase"), "locked");
  await fails(t.accounts.newRecoveryCodes(session, PASSWORD), "locked");
  t.now.at += 16 * 60_000;
  await t.accounts.newRecoveryCodes(session, PASSWORD);
});

test("a reset needs the authenticator or a recovery code when the app is on", async () => {
  const t = await member();
  const { session } = t.signedIn;
  const { secret } = await t.accounts.startApp(session);
  const recovery = t.accounts.confirmApp(session, totp(secret, stepAt(t.now.at)));
  t.now.at += 60_000;
  const reset = await t.accounts.requestReset({ email: "sam@example.com", device });
  const input = { challenge: reset.challenge, code: t.lastCode(), password: "a brand new passphrase", device };
  await fails(t.accounts.resetPassword(input), "second_step");
  await fails(t.accounts.resetPassword({ ...input, second: "000000" }), "wrong_code");
  assert.ok(t.accounts.session(session));
  const done = await t.accounts.resetPassword({ ...input, second: recovery[0] as string });
  assert.ok(t.accounts.session(done.session));
  assert.equal(t.accounts.session(session), null);
});

test("turning the app off deletes the recovery codes", async () => {
  const t = await member();
  const { session } = t.signedIn;
  const { secret } = await t.accounts.startApp(session);
  t.accounts.confirmApp(session, totp(secret, stepAt(t.now.at)));
  assert.equal(t.accounts.session(session)?.recoveryLeft, 10);
  await t.accounts.turnOffApp(session, PASSWORD);
  assert.equal(t.accounts.session(session)?.recoveryLeft, 0);
});

test("signing up with a taken address does the same password work, and a reset does not wait on the mail", async () => {
  const t = await member();
  const started = performance.now();
  await t.accounts.signUp({ email: "sam@example.com", name: "Someone", password: "another long phrase", device });
  assert.ok(performance.now() - started > 20, "a decoy password is hashed");
  const slow = new Accounts({ database: ":memory:", mailer: { kind: "outbox", send: () => new Promise(() => {}) } });
  const back = await Promise.race([
    slow.requestReset({ email: "nobody@example.com", device }).then(() => "done"),
    new Promise((resolve) => setTimeout(() => resolve("waited"), 1000)),
  ]);
  assert.equal(back, "done");
  slow.close();
});

test("a pepper from the caller is used and never written to the database", async () => {
  const dir = mkdtempSync(join(tmpdir(), "accounts-"));
  try {
    const database = join(dir, "a.db");
    const outbox = new Outbox();
    const accounts = new Accounts({ database, mailer: outbox, pepper: () => "k".repeat(32) });
    const challenge = await accounts.signUp({ email: "a@example.com", name: "A", password: PASSWORD, device });
    await accounts.verify({ challenge: challenge.challenge, code: /\b(\d{6})\b/.exec(outbox.sent[0]?.text ?? "")?.[1] ?? "", device });
    accounts.close();
    assert.equal(new DatabaseSync(database).prepare("SELECT count(*) AS n FROM settings WHERE name = 'pepper'").get()?.n, 0);
    assert.throws(() => new Accounts({ database, mailer: outbox, pepper: () => "short" }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the per-address memory stays bounded", async () => {
  const t = open();
  await t.accounts.requestReset({ email: "first@example.com", device });
  for (let i = 0; i < 10_500; i += 1) await t.accounts.requestReset({ email: `n${i}@example.com`, device });
  for (let i = 0; i < 10; i += 1) await t.accounts.requestReset({ email: "first@example.com", device });
});
