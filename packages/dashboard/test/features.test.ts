import assert from "node:assert/strict";
import test from "node:test";
import { only } from "../web/src/features/feed.ts";
import { JUMPS, press } from "../web/src/features/keys.ts";
import { add, KEEP, parse, readAll, unread, type Notice } from "../web/src/features/notices.ts";
import { rank, score } from "../web/src/features/search.ts";

test("search matches letters in order, and puts whole words first", () => {
  assert.equal(score("xyz", "Dashboard"), null);
  assert.equal(score("dash rules", "Dashboard"), null, "every word must match");
  assert.deepEqual(rank("dep", ["Domains", "Start a deploy task", "Deploys"], (one) => one), ["Deploys", "Start a deploy task"]);
  assert.deepEqual(rank("sdt", ["Switch to dark theme", "Rules"], (one) => one), ["Switch to dark theme"]);
  assert.deepEqual(rank("", ["b", "a"], (one) => one), ["b", "a"]);
});

test("g then a letter jumps to a page, and single keys run their commands", () => {
  const first = press(false, "g");
  assert.deepEqual(first, { after: true });
  assert.deepEqual(press(first.after, "p").command, { run: "go", path: "/deploys" });
  assert.deepEqual(press(true, "d").command, { run: "go", path: "/" });
  assert.deepEqual(press(true, "n").command, { run: "go", path: "/needs-you" });
  assert.deepEqual(press(false, "n").command, { run: "task" });
  assert.deepEqual(press(false, "?").command, { run: "help" });
  assert.equal(press(false, "p").command, undefined);
  assert.equal(new Set(JUMPS.map(([key]) => key)).size, JUMPS.length, "no two pages share a letter");
});

test("notifications are listed once, capped, counted and read", () => {
  const one = { id: "a", tone: "ask", text: "Approval needed", at: 1 } as const;
  let list: readonly Notice[] = add(add([], one), one);
  assert.deepEqual([list.length, unread(list)], [1, 1]);
  list = readAll(list);
  assert.equal(unread(list), 0);
  assert.equal(readAll(list), list);
  for (let i = 0; i < KEEP + 5; i += 1) list = add(list, { ...one, id: String(i) });
  assert.equal(list.length, KEEP);
});

test("saved notifications that aren't well formed are left out", () => {
  const good: Notice = { id: "a", tone: "good", text: "Finished", at: 1, to: "/chats/1", read: false };
  assert.deepEqual(parse(JSON.stringify([good, { id: "b" }, { ...good, to: "//evil.example" }, { ...good, to: "javascript:x" }, null])), [good]);
  assert.deepEqual(parse("not json"), []);
  assert.deepEqual(parse("{}"), []);
  assert.deepEqual(parse(null), []);
});

test("the feed filters by kind", () => {
  const entry = (kind: string) => ({ at: "", kind, title: kind, detail: "", chatId: null });
  const all = ["task", "approval", "deploy", "failure", "rules"].map(entry);
  assert.equal(only("all", all).length, 5);
  assert.deepEqual(only("agents", all).map(({ kind }) => kind), ["task", "failure"]);
  assert.deepEqual(only("deploys", all).map(({ kind }) => kind), ["deploy"]);
});
