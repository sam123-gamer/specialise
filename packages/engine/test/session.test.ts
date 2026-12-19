import assert from "node:assert/strict";
import { access, chmod, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ProviderError } from "../src/provider.ts";
import { project, results, start } from "./helpers.ts";

const exists = (path: string) => access(path).then(() => true, () => false);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("reads, edits, runs a command and finishes", async (t) => {
  const root = await project(t, { "a.txt": "one\ntwo\n" });
  const { session, asked, events } = start(root, [
    { calls: [["read_file", { path: "a.txt" }]] },
    { calls: [["edit_file", { path: "a.txt", old_text: "two", new_text: "2" }]] },
    { calls: [["run_command", { command: "cat a.txt" }]] },
    { text: "Done." },
  ]);
  assert.deepEqual(await session.send("go"), { status: "completed", text: "Done." });
  assert.deepEqual(results(session).map((r) => [r.output, r.isError]), [
    ["1\tone\n2\ttwo\n3\t", false], ["Edited a.txt.", false], ["one\n2", false],
  ]);
  assert.deepEqual(asked.map((a) => [a.action, a.target]), [["edit", "a.txt"], ["shell", "cat a.txt"]]);
  assert.equal(asked[0]?.preview, "@@ line 2 @@\n-two\n+2");
  assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i + 1));
});

test("a denied tool never runs, and the model is told", async (t) => {
  const root = await project(t);
  const { session, events } = start(root, [
    { calls: [["run_command", { command: "touch ran" }], ["write_file", { path: "x", content: "y" }]] },
    { text: "ok" },
  ], { approve: async () => "deny" });
  await session.send("go");
  assert.equal(await exists(join(root, "ran")), false);
  assert.equal(await exists(join(root, "x")), false);
  assert.ok(results(session).every((r) => r.isError && /denied/.test(r.output)));
  assert.ok(!events.some((e) => e.type === "tool_started"));
});

test("a deny rule blocks without asking, even for something approved earlier", async (t) => {
  const root = await project(t, { ".git/config": "x" });
  const { session, asked } = start(root, [
    { calls: [["write_file", { path: ".git/config", content: "bad" }]] },
    { text: "ok" },
  ]);
  await session.send("go");
  assert.equal(asked.length, 0);
  assert.equal(await readFile(join(root, ".git/config"), "utf8"), "x");
});

test("session approval covers only that exact action", async (t) => {
  const root = await project(t);
  const { session, asked } = start(root, [
    { calls: [["run_command", { command: "echo *" }], ["run_command", { command: "echo *" }], ["run_command", { command: "echo hi" }]] },
    { text: "ok" },
  ], { approve: async () => "session" });
  await session.send("go");
  assert.deepEqual(asked.map((a) => a.target), ["echo *", "echo hi"]);
});

test("bad arguments, unknown tools and damaged calls come back as errors", async (t) => {
  const root = await project(t);
  const { session, asked } = start(root, [
    { calls: [["write_file", { path: "x" }], ["nope", {}], ["run_command", { command: "ls", extra: 1 }]] },
    { text: "ok" },
  ]);
  assert.equal((await session.send("go")).status, "completed");
  assert.equal(asked.length, 0);
  assert.ok(results(session).every((r) => r.isError));
});

test("a cut-off answer never runs its tools", async (t) => {
  for (const stop of ["length", "refusal"] as const) {
    const root = await project(t);
    const { session, asked } = start(root, [
      { calls: [["write_file", { path: "x", content: "half" }]], stop },
      { text: "ok" },
    ]);
    const { status } = await session.send("go");
    assert.equal(status, stop === "length" ? "completed" : "refused");
    assert.equal(asked.length, 0);
    assert.equal(results(session).length, 1);
  }
});

test("stopping ends the command and everything it started", async (t) => {
  const root = await project(t);
  const { session } = start(root, [
    // The inner process ignores a polite request to end.
    { calls: [
      ["run_command", { command: "(trap '' TERM; echo $$ > outer; sh -c 'trap \"\" TERM; echo $$ > inner; while :; do sleep 0.1; done') & sleep 60" }],
      ["run_command", { command: "touch second" }],
    ] },
  ]);
  const running = session.send("go");
  while (!(await exists(join(root, "inner")))) await sleep(10);
  await sleep(50);
  const pid = Number(await readFile(join(root, "inner"), "utf8"));
  assert.ok(alive(pid));
  session.stop();
  assert.equal((await running).status, "stopped");
  assert.equal(alive(pid), false);
  assert.equal(await exists(join(root, "second")), false);
  assert.equal(results(session).length, 2, "every call still has a result");
  assert.equal(session.state, "idle");
});

test("a command's background processes end with it", async (t) => {
  const root = await project(t);
  const { session } = start(root, [
    { calls: [["run_command", { command: "sleep 60 & echo $!" }]] },
    { text: "ok" },
  ]);
  const began = Date.now();
  await session.send("go");
  assert.ok(Date.now() - began < 5000);
  assert.equal(alive(Number(results(session)[0]?.output)), false);
});

test("commands time out, and failures report their exit code", async (t) => {
  const root = await project(t);
  const { session } = start(root, [
    { calls: [["run_command", { command: "echo start; sleep 30", timeout_seconds: 1 }], ["run_command", { command: "exit 3" }]] },
    { text: "ok" },
  ]);
  await session.send("go");
  const [slow, failed] = results(session);
  assert.match(slow?.output ?? "", /start[\s\S]*Stopped after 1 seconds/);
  assert.match(failed?.output ?? "", /Exit code 3/);
});

test("stopping works while waiting for approval, the model or a pause", async (t) => {
  const root = await project(t);
  const waiting = start(root, [{ calls: [["run_command", { command: "touch ran" }]] }], {
    approve: () => new Promise(() => {}),
    onEvent: (e) => { if (e.type === "approval_requested") waiting.session.stop(); },
  });
  assert.equal((await waiting.session.send("go")).status, "stopped");
  assert.equal(await exists(join(root, "ran")), false);

  const thinking = start(root, [{ before: async (signal) => { thinking.session.stop(); await sleep(5000, null, { signal }); } }]);
  assert.equal((await thinking.session.send("go")).status, "stopped");

  const paused = start(root, [{ text: "x" }]);
  const run = paused.session.send("go");
  paused.session.pause();
  paused.session.stop();
  assert.equal((await run).status, "stopped");

  const next = start(root, [{ calls: [["run_command", { command: "sleep 9" }]] }, { text: "after" }], {
    onEvent: (e) => { if (e.type === "tool_started") setTimeout(() => next.session.stop(), 50); },
  });
  assert.equal((await next.session.send("go")).status, "stopped");
  assert.deepEqual(await next.session.send("again"), { status: "completed", text: "after" });
});

test("pausing holds the next tool until resumed", async (t) => {
  const root = await project(t);
  const { session } = start(root, [
    { calls: [["run_command", { command: "touch ran" }]] }, { text: "ok" },
  ], { approve: async () => { session.pause(); return "once"; } });
  const run = session.send("go");
  while (session.state !== "paused") await sleep(5);
  await sleep(50);
  assert.equal(await exists(join(root, "ran")), false);
  session.resume();
  assert.equal((await run).status, "completed");
  assert.equal(await exists(join(root, "ran")), true);
});

test("guidance reaches the model before its next step, and isn't lost at the end", async (t) => {
  const root = await project(t, { a: "x" });
  const { session, provider } = start(root, [
    { calls: [["read_file", { path: "a" }]], before: () => session.steer("use tabs") },
    { text: "done", before: () => session.steer("one more thing") },
    { text: "really done" },
  ]);
  assert.equal((await session.send("go")).text, "really done");
  assert.deepEqual(provider.seen[1]?.at(-1), { role: "user", text: "use tabs" });
  assert.deepEqual(provider.seen[2]?.at(-1), { role: "user", text: "one more thing" });
});

test("history is only ever added to", async (t) => {
  const root = await project(t, { a: "x" });
  const { session, provider } = start(root, [
    { calls: [["read_file", { path: "a" }]] },
    { text: "part", error: new ProviderError("network", "broke") },
    { text: "done" },
    { text: "second" },
  ]);
  await session.send("go");
  await session.send("more");
  for (const [i, messages] of provider.seen.entries()) {
    const earlier = provider.seen[i - 1] ?? [];
    assert.deepEqual(messages.slice(0, earlier.length), earlier);
  }
});

test("retries passing problems, discards broken text and gives up on real ones", async (t) => {
  const root = await project(t);
  const flaky = start(root, [
    { text: "half", error: new ProviderError("network", "broke") },
    { error: new ProviderError("overloaded", "busy") },
    { text: "whole" },
  ]);
  assert.deepEqual(await flaky.session.send("go"), { status: "completed", text: "whole" });
  assert.equal(flaky.events.filter((e) => e.type === "turn_discarded").length, 1);
  assert.equal(flaky.events.filter((e) => e.type === "retrying").length, 2);

  const badKey = start(root, [{ error: new ProviderError("auth", "bad key") }]);
  assert.deepEqual(await badKey.session.send("go"), { status: "failed", text: "", detail: "bad key" });

  const down = start(root, Array.from({ length: 4 }, () => ({ error: new ProviderError("network", "down") })));
  assert.equal((await down.session.send("go")).status, "failed");
  assert.equal(down.provider.seen.length, 4);
});

test("a model that never finishes hits the turn limit", async (t) => {
  const root = await project(t, { a: "x" });
  const { session } = start(root, Array.from({ length: 5 }, () => ({ calls: [["read_file", { path: "a" }]] as [string, unknown][] })), { maxTurns: 3 });
  assert.equal((await session.send("go")).status, "limit");
});

test("undo restores the agent's work, keeps the user's and tells the model", async (t) => {
  const root = await project(t, { "a.sh": "old\n", "b.txt": "old\n" });
  await chmod(join(root, "a.sh"), 0o755);
  const { session, provider } = start(root, [
    { calls: [
      ["edit_file", { path: "a.sh", old_text: "old", new_text: "mid" }],
      ["edit_file", { path: "a.sh", old_text: "mid", new_text: "new" }],
      ["edit_file", { path: "b.txt", old_text: "old", new_text: "new" }],
      ["write_file", { path: "deep/c.txt", content: "c" }],
    ] },
    { text: "ok" }, { text: "ok" },
  ]);
  await session.send("go");
  assert.equal(await readFile(join(root, "a.sh"), "utf8"), "new\n");
  assert.equal((await stat(join(root, "a.sh"))).mode & 0o777, 0o755);
  await writeFile(join(root, "b.txt"), "mine\n");

  assert.deepEqual(await session.undo(), { restored: ["a.sh", "deep/c.txt"], skipped: ["b.txt"] });
  assert.equal(await readFile(join(root, "a.sh"), "utf8"), "old\n");
  assert.equal((await stat(join(root, "a.sh"))).mode & 0o777, 0o755);
  assert.equal(await readFile(join(root, "b.txt"), "utf8"), "mine\n");
  assert.equal(await exists(join(root, "deep/c.txt")), false);
  await session.send("next");
  assert.match(JSON.stringify(provider.seen.at(-1)?.at(-1)), /undid your changes to: a\.sh, deep\/c\.txt/);
});

test("a file changed while approval was pending isn't overwritten", async (t) => {
  const root = await project(t, { a: "one\n" });
  const { session } = start(root, [
    { calls: [["edit_file", { path: "a", old_text: "one", new_text: "two" }]] }, { text: "ok" },
  ], { approve: async () => { await writeFile(join(root, "a"), "one\nmine\n"); return "once"; } });
  await session.send("go");
  assert.equal(await readFile(join(root, "a"), "utf8"), "one\nmine\n");
  assert.match(results(session)[0]?.output ?? "", /changed since it was read/);
});

test("edits must match once and keep the file's exact bytes", async (t) => {
  const bytes = "\uFEFFa\r\nx\r\nx\r\n";
  const root = await project(t, { f: bytes });
  const { session } = start(root, [
    { calls: [
      ["edit_file", { path: "f", old_text: "x", new_text: "y" }],
      ["edit_file", { path: "f", old_text: "gone", new_text: "y" }],
      ["edit_file", { path: "f", old_text: "a\r\n", new_text: "$& b\r\n" }],
    ] }, { text: "ok" },
  ]);
  await session.send("go");
  assert.deepEqual(results(session).map((r) => r.isError), [true, true, false]);
  assert.equal(await readFile(join(root, "f"), "utf8"), "\uFEFF$& b\r\nx\r\nx\r\n");
});

test("commands don't receive keys, and searches skip secret files", async (t) => {
  const root = await project(t, { ".env": "TOKEN=hunter2", "src/a.ts": "const TOKEN = 1;", "node_modules/x.js": "TOKEN" });
  process.env.FAKE_PROVIDER_KEY = "planted-secret";
  t.after(() => delete process.env.FAKE_PROVIDER_KEY);
  const { session } = start(root, [
    { calls: [["run_command", { command: "env" }], ["search_text", { pattern: "TOKEN" }], ["find_files", { pattern: "**" }]] },
    { text: "ok" },
  ]);
  await session.send("go");
  const [env, found, files] = results(session);
  assert.doesNotMatch(env?.output ?? "", /planted-secret/);
  assert.equal(found?.output, "src/a.ts:1: const TOKEN = 1;");
  assert.equal(files?.output, "src/a.ts");
});

test("a search that would run forever can be stopped", async (t) => {
  const root = await project(t, { a: `${"a".repeat(40)}!` });
  const { session } = start(root, [{ calls: [["search_text", { pattern: "^(a+)+$" }]] }], {
    onEvent: (e) => { if (e.type === "tool_started") setTimeout(() => session.stop(), 200); },
  });
  const began = Date.now();
  assert.equal((await session.send("go")).status, "stopped");
  assert.ok(Date.now() - began < 3000);
});
