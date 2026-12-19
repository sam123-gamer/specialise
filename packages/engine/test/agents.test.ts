import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { condensed, transcript } from "../src/condense.ts";
import type { Message } from "../src/messages.ts";
import { projectNotes } from "../src/notes.ts";
import { kindFromStatus, ProviderError, type ModelEvent, type ModelRequest, type Provider } from "../src/provider.ts";
import { Session } from "../src/session.ts";
import { describeChange } from "../src/tools/files.ts";
import { project, results, start } from "./helpers.ts";

type Answerer = (request: ModelRequest) => { text?: string; calls?: [string, unknown][]; input?: number } | Promise<never>;

/** Answers by looking at the latest message, so sub-agents can run in any order. */
class Responder implements Provider {
  readonly id = "responder";
  readonly seen: ModelRequest[] = [];
  readonly #answer: Answerer;
  constructor(answer: Answerer) { this.#answer = answer; }
  async *stream(request: ModelRequest): AsyncGenerator<ModelEvent> {
    this.seen.push({ ...request, messages: structuredClone([...request.messages]) });
    const n = this.seen.length;
    const { text = "", calls = [], input = 10 } = await this.#answer(request);
    yield {
      type: "done", stop: calls.length > 0 ? "tools" : "end", model: request.model,
      usage: { input, cacheRead: 0, cacheWrite: 0, output: 1 },
      message: { role: "assistant", text, calls: calls.map(([name, value], i) => ({ id: `${n}-${i}`, name, input: value })) },
    };
  }
}
const textOf = (message: Message | undefined) => (message?.role === "user" ? message.text : "");

test("sub-agents run together, ask one at a time, and share the main agent's undo", async (t) => {
  const root = await project(t, { "a.txt": "a", "b.txt": "b" });
  const provider = new Responder(({ messages }) => {
    const first = textOf(messages[0]);
    const done = messages.at(-1)?.role === "tool";
    if (first === "both") {
      return done ? { text: "All done" } : { calls: [["delegate", { title: "A", task: "a" }], ["delegate", { title: "B", task: "b" }]] };
    }
    return done ? { text: `changed ${first}` } : { calls: [["edit_file", { path: `${first}.txt`, old_text: first, new_text: "new" }]] };
  });
  let open = 0;
  const from: unknown[] = [];
  const agents = new Set<string | undefined>();
  const session = new Session({
    root, provider, model: "m",
    onEvent: (event) => agents.add(event.agent),
    async approve(_proposal, _signal, source) {
      from.push(source.agent);
      open += 1;
      assert.equal(open, 1, "one question at a time");
      await new Promise((resolve) => setTimeout(resolve, 10));
      open -= 1;
      return "once";
    },
  });
  assert.equal((await session.send("both")).text, "All done");
  assert.deepEqual(results(session).map(({ output }) => output), ["changed a", "changed b"]);
  assert.equal(new Set(from).size, 2);
  assert.equal(agents.size, 3);
  assert.ok(provider.seen.every(({ messages, tools }) => textOf(messages[0]) === "both" || !tools.some(({ name }) => name === "delegate")));
  assert.deepEqual((await session.undo()).restored.sort(), ["a.txt", "b.txt"]);
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "a");
});

test("one sub-agent can be stopped without stopping the main agent", async (t) => {
  const root = await project(t);
  const provider = new Responder(({ messages }) => {
    if (textOf(messages[0]) === "slow") return { calls: [["run_command", { command: "sleep 30" }]] };
    return messages.at(-1)?.role === "tool" ? { text: "Carried on" } : { calls: [["delegate", { title: "Slow", task: "slow" }]] };
  });
  let id = "";
  const session: Session = new Session({
    root, provider, model: "m", approve: async () => "once",
    onEvent(event) {
      if (event.type === "agent_started") id = event.id;
      if (event.type === "tool_started" && event.agent === id) setTimeout(() => session.stop(id), 20);
    },
  });
  const result = await session.send("go");
  assert.deepEqual([result.status, result.text], ["completed", "Carried on"]);
  assert.match(results(session)[0]?.output ?? "", /user stopped this sub-agent/);
});

test("a long conversation is condensed before it stops fitting, keeping the request word for word", async (t) => {
  const root = await project(t, { "a.txt": "a" });
  const provider = new Responder(({ system, messages }) => {
    if (system.startsWith("You condense")) return { text: "SUMMARY" };
    if (textOf(messages[0]).includes("SUMMARY")) return { text: "Finished" };
    return { calls: [["read_file", { path: "a.txt" }]], input: 900 };
  });
  const events: string[] = [];
  const session = new Session({ root, provider, model: "m", context: 1000, approve: async () => "once", onEvent: ({ type }) => events.push(type) });
  assert.equal((await session.send("Keep it under 5 lines")).text, "Finished");
  assert.ok(events.includes("compacted"));
  assert.match(textOf(session.history[0]), /SUMMARY[\s\S]*Keep it under 5 lines/);
});

test("a provider saying the conversation is too long leads to condensing once, not a loop", async (t) => {
  const root = await project(t);
  let condensings = 0;
  const provider = new Responder(({ system, messages }) => {
    if (system.startsWith("You condense")) { condensings += 1; return { text: "SUMMARY" }; }
    if (messages.length === 1 && textOf(messages[0]) === "one") return { text: "ok" };
    return Promise.reject(new ProviderError("too_long", "Too long."));
  });
  const session = new Session({ root, provider, model: "m", approve: async () => "once" });
  await session.send("one");
  assert.equal((await session.send("two")).status, "failed");
  assert.equal(condensings, 1);
  assert.equal(kindFromStatus(400, "This model's maximum context length is 8192 tokens"), "too_long");
  assert.equal(kindFromStatus(400, "Unknown field"), "bad_request");
});

test("a saved conversation carries on, and changing the copy doesn't change the session", async (t) => {
  const root = await project(t);
  const saved: Message[] = [{ role: "user", text: "hi" }, { role: "assistant", text: "hello", calls: [] }];
  const { session, provider } = start(root, [{ text: "again" }], { history: saved });
  saved.pop();
  await session.send("more");
  assert.deepEqual(provider.seen[0]?.map(({ role }) => role), ["user", "assistant", "user"]);
});

test("a model stuck on one call is told to try something else", async (t) => {
  const root = await project(t, { "a.txt": "a" });
  const read = { calls: [["read_file", { path: "a.txt" }]] as [string, unknown][] };
  const { session } = start(root, [read, read, read, read, read, { text: "ok" }]);
  await session.send("go");
  assert.deepEqual(results(session).map(({ isError }) => isError), [false, false, false, false, true]);
  assert.match(results(session)[4]?.output ?? "", /exact call several times/);
});

test("the project's notes reach the model only when they're readable text", async (t) => {
  const root = await project(t, { "CLAUDE.md": "Use tabs." });
  const { realpathSync } = await import("node:fs");
  const real = realpathSync(root);
  assert.deepEqual(projectNotes(real), { name: "CLAUDE.md", text: "Use tabs." });
  await writeFile(join(root, "CLAUDE.md"), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe]));
  assert.equal(projectNotes(real), null);
});

test("separate changes show as separate parts, and replace_all changes every match", async (t) => {
  assert.equal(describeChange("a\nb\nc\nd\ne", "A\nb\nc\nd\nE"), "@@ line 1 @@\n-a\n+A\n@@ line 5 @@\n-e\n+E");
  assert.equal(describeChange("", "x\ny"), "@@ line 1 @@\n+x\n+y");
  const root = await project(t, { "a.txt": "x $& x" });
  const { session } = start(root, [{ calls: [["edit_file", { path: "a.txt", old_text: "x", new_text: "$&", replace_all: true }]] }, { text: "ok" }]);
  await session.send("go");
  assert.equal(await readFile(join(root, "a.txt"), "utf8"), "$& $& $&");
});

test("a transcript stays within its limit and condensing keeps the latest request", () => {
  const history: Message[] = [
    { role: "user", text: "old" }, { role: "tool", results: [{ callId: "1", output: "z".repeat(9000), isError: false }] }, { role: "user", text: "newest" },
  ];
  assert.ok(transcript(history, 1000).length < 1100);
  assert.match(textOf(condensed("S", history)), /newest/);
  assert.doesNotMatch(textOf(condensed("S", history)), /old/);
});
