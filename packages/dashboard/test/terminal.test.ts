import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createApi, type App } from "../server/api.ts";
import type { Chats } from "../server/chats.ts";
import { Store } from "../server/store.ts";
import { Terminals } from "../server/terminal.ts";
import type { Chat, Live, TerminalRun } from "../shared/types.ts";
import { collector, folder, until } from "./helpers.ts";

type Output = Extract<Live, { type: "terminal" }>;

function terminals(t: TestContext, options: { timeoutMs?: number; maxChars?: number } = {}) {
  const { messages, broadcast } = collector();
  const logged: { kind: string; title: string; detail: string; chatId: string }[] = [];
  const shell = new Terminals({ log: (kind, title, detail, chatId) => void logged.push({ kind, title, detail, chatId }), broadcast, ...options });
  t.after(() => shell.stopAll());
  const output = (run: string) => messages.filter((message): message is Output => message.type === "terminal" && message.run === run);
  const ended = (run: string) => until(() => output(run).find(({ ended }) => ended)?.ended);
  return { shell, logged, output, ended };
}

test("a command runs in the project folder, without the app's secrets, and streams its output", async (t) => {
  const work = realpathSync(await folder(t));
  process.env.SPECIALISE_TEST_SECRET = "do-not-share";
  t.after(() => { delete process.env.SPECIALISE_TEST_SECRET; });
  const { shell, logged, output, ended } = terminals(t);
  const run = shell.run("chat-1", work, "pwd; echo first; echo \"secret=$SPECIALISE_TEST_SECRET\"; echo oops >&2; exit 3");
  const end = await ended(run.id);
  assert.equal(end.reason, "exited");
  assert.equal(end.code, 3);
  // The pieces put together, each at its place, make the whole output.
  let whole = "";
  for (const { at, text } of output(run.id)) {
    assert.equal(at, whole.length);
    whole += text;
  }
  assert.match(whole, new RegExp(`^${work}\nfirst\nsecret=\n`));
  assert.match(whole, /oops/);
  assert.equal(shell.latest("chat-1")?.output, whole);
  assert.deepEqual(logged.map(({ kind, chatId }) => [kind, chatId]), [["terminal", "chat-1"], ["terminal", "chat-1"]]);
  assert.match(logged[0]?.title ?? "", /^Ran pwd/);
  assert.match(logged[1]?.title ?? "", /^Exit code 3: pwd/);
  assert.match(logged[1]?.detail ?? "", /first/);
});

test("one command at a time per chat, and Stop ends everything it started", async (t) => {
  const work = realpathSync(await folder(t));
  const { shell, ended, logged } = terminals(t);
  const run = shell.run("chat-1", work, "sleep 30 & echo $! > child.pid; sleep 30");
  assert.throws(() => shell.run("chat-1", work, "ls"), /already running/);
  const other = shell.run("chat-2", work, "echo other");
  assert.equal((await ended(other.id)).code, 0);
  const child = Number(await until(() => readFile(join(work, "child.pid"), "utf8").catch(() => "")));
  const started = Date.now();
  shell.stop("chat-1");
  const end = await ended(run.id);
  assert.equal(end.reason, "stopped");
  assert.ok(Date.now() - started < 5000);
  assert.throws(() => process.kill(child, 0), /ESRCH/, "the background sleep was stopped too");
  assert.match(logged.at(-1)?.title ?? "", /^Stopped: sleep 30/);
  // The chat can run another one now.
  const next = shell.run("chat-1", work, "echo again");
  assert.equal((await ended(next.id)).code, 0);
});

test("commands stop at the time limit, and at the output limit", async (t) => {
  const work = realpathSync(await folder(t));
  const slow = terminals(t, { timeoutMs: 300 });
  const late = slow.shell.run("chat-1", work, "sleep 30");
  assert.equal((await slow.ended(late.id)).reason, "timeout");

  const loud = terminals(t, { maxChars: 5000 });
  const run = loud.shell.run("chat-1", work, "yes");
  assert.equal((await loud.ended(run.id)).reason, "limit");
  const sent = loud.output(run.id).reduce((total, { text }) => total + text.length, 0);
  assert.equal(sent, 5000);
  assert.equal(loud.shell.latest("chat-1")?.output.length, 5000);
});

test("the API runs commands only in a chat's own project folder", async (t) => {
  const home = await folder(t);
  const work = realpathSync(await folder(t));
  const store = new Store(join(home, "app.db"));
  t.after(() => store.close());
  store.useProject({ path: work, name: "work" });
  const list: Chat[] = [
    { id: "ok", folder: work } as Chat,
    { id: "home", folder: homedir() } as Chat,
    { id: "gone", folder: join(work, "missing") } as Chat,
  ];
  const chats = {
    list: () => list,
    get: (id: string) => {
      const found = list.find((chat) => chat.id === id);
      if (!found) throw new Error("That chat was deleted.");
      return found;
    },
  } as unknown as Chats;
  const { messages, broadcast } = collector();
  const api = createApi({ store, chats, broadcast, account: { methods: {} } } as unknown as App);

  await assert.rejects(async () => api.runCommand.run({ id: "nope", command: "ls" }), /deleted/);
  await assert.rejects(async () => api.runCommand.run({ id: "home", command: "ls" }), /not your whole home folder/);
  await assert.rejects(async () => api.runCommand.run({ id: "gone", command: "ls" }), /no folder/);
  assert.equal(api.runCommand.input.safeParse({ id: "ok", command: "   " }).success, false);

  const run: TerminalRun = await api.runCommand.run({ id: "ok", command: "pwd" });
  await until(() => messages.some((message) => message.type === "terminal" && message.run === run.id && message.ended));
  assert.equal((await api.terminal.run({ id: "ok" }))?.output.trim(), work);
  assert.equal(await api.terminal.run({ id: "home" }), null);
  api.stopCommand.run({ id: "ok" });
  assert.deepEqual(store.activity("pwd", 10).map(({ kind, chatId }) => [kind, chatId]), [["terminal", "ok"], ["terminal", "ok"]]);
});
