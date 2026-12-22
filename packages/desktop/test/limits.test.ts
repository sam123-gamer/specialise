import assert from "node:assert/strict";
import { test } from "node:test";
import { codeLimit, limiter, linkLimit, listenToService } from "../src/limits.ts";

type Listener = (raw: unknown) => void;
const channel = () => {
  const listeners: Listener[] = [];
  return { on: (_event: "message", listener: Listener) => void listeners.push(listener), send: (raw: unknown) => listeners.forEach((listener) => listener(raw)), listeners };
};

test("a code message after ready still produces a notification", () => {
  const child = channel();
  const seen: string[] = [];
  listenToService(child, { code: (code) => void seen.push(`code ${code}`), ready: (port) => void seen.push(`ready ${port}`), failed: (message) => void seen.push(`failed ${message}`) });
  child.send({ type: "ready", port: 4321 });
  child.send({ type: "code", code: "123456", minutes: 10 });
  child.send({ type: "code", code: "654321", minutes: 10 });
  child.send({ type: "nonsense" });
  assert.deepEqual(seen, ["ready 4321", "code 123456", "code 654321"]);
  assert.equal(child.listeners.length, 1);
});

test("a failed start is reported and bad codes are ignored", () => {
  const child = channel();
  const seen: string[] = [];
  listenToService(child, { code: (code) => void seen.push(code), ready: () => {}, failed: (message) => void seen.push(message) });
  child.send({ type: "code", code: "12ab56", minutes: 10 });
  child.send({ type: "failed", message: "no port" });
  assert.deepEqual(seen, ["no port"]);
});

test("sign-in notifications are limited to one every 30 seconds", () => {
  let now = 1_000;
  const may = codeLimit(() => now);
  assert.equal(may(), true);
  now += 29_000;
  assert.equal(may(), false);
  now += 1_001;
  assert.equal(may(), true);
});

test("links are limited to three every 10 seconds", () => {
  let now = 0;
  const may = linkLimit(() => now);
  assert.deepEqual([may(), may(), may(), may()], [true, true, true, false]);
  now = 10_000;
  assert.equal(may(), true);
  assert.equal(limiter(1, 5, () => 0)(), true);
});

test("the sign-in code is passed to the notification explicitly", async (t) => {
  const { createAccounts } = await import("../../dashboard/server/account.ts");
  const { Store } = await import("../../dashboard/server/store.ts");
  const { FakeKeys } = await import("../../dashboard/test/helpers.ts");
  const calls: { text: string; code: string | undefined }[] = [];
  const store = new Store(":memory:");
  const made = await createAccounts({ database: ":memory:", keys: new FakeKeys(), store, print: (email, code) => void calls.push({ text: email.text, code }) });
  t.after(() => {
    made.close();
    store.close();
  });
  await made.accounts.signUp({ email: "a@example.com", name: "A", password: "a long test passphrase", device: { label: "test" } });
  assert.equal(calls.length, 1);
  assert.match(calls[0]?.code ?? "", /^\d{6}$/);
  assert.ok(calls[0]?.text.includes(calls[0]?.code ?? "x"));
});
