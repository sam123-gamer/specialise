import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { query } from "@anthropic-ai/claude-agent-sdk";
import { DEFAULT_RULES, defineTool, type Approval, type EventBody, type ProposedAction } from "@specialise/engine";
import { z } from "zod";
import { AcpRunner } from "../server/agents/acp.ts";
import { ClaudeCodeRunner, propose } from "../server/agents/claude-code.ts";
import type { Host } from "../server/agents/runner.ts";
import { folder, until } from "./helpers.ts";

async function host(t: TestContext, answer: Approval = "once", extra: Partial<Host> = {}) {
  const events: (EventBody & { agent?: string })[] = [];
  const asked: ProposedAction[] = [];
  let external: string | null = null;
  const value: Host = {
    folder: await folder(t), rules: () => DEFAULT_RULES, tools: () => [],
    emit: (body, agent) => void events.push({ ...body, ...(agent === undefined ? {} : { agent }) }),
    ask: async (proposal) => { asked.push(proposal); return answer; },
    external: () => external, saveExternal: (id) => { external = id; }, ...extra,
  };
  return { value, events, asked, external: () => external };
}
const fixture = { command: process.execPath, args: [join(import.meta.dirname, "fixtures/acp-agent.ts")] };

test("an ACP agent's actions need the same approval, and lasting permission is never handed over", async (t) => {
  for (const [answer, chosen] of [["once", "yes"], ["deny", "no"], ["session", "yes"]] as const) {
    const { value, events, asked } = await host(t, answer);
    const runner = new AcpRunner(value, "Fixture", fixture);
    t.after(() => runner.close());
    const result = await runner.send("go");
    assert.deepEqual([result.status, result.text], ["completed", `Answer was ${chosen}`]);
    assert.deepEqual([asked[0]?.action, asked[0]?.target], ["shell", "npm test"]);
    assert.ok(events.some((event) => event.type === "tool_finished" && event.isError === (chosen === "no")));
    if (answer === "session") {
      await runner.send("again");
      assert.equal(asked.length, 1, "remembered here, and only here");
    }
    runner.close();
  }
});

test("an ACP agent can be stopped, and a missing one explains itself", async (t) => {
  const { value, events } = await host(t);
  const runner = new AcpRunner(value, "Fixture", fixture);
  t.after(() => runner.close());
  const running = runner.send("wait");
  await until(() => events.some(({ type }) => type === "text"));
  runner.stop();
  assert.equal((await running).status, "stopped");
  const missing = await new AcpRunner(value, "Nothing", { command: "/no/such/agent", args: [] }).send("go");
  assert.match(missing.detail ?? "", /couldn't be started/);
});

test("Claude Code's requests are put in our terms", () => {
  const p = (name: string, input: Record<string, unknown>) => propose(name, input, "/work/app");
  assert.deepEqual([p("Bash", { command: "ls" }).action, p("Bash", { command: "ls" }).target], ["shell", "ls"]);
  const edit = p("Edit", { file_path: "/work/app/src/a.ts", old_string: "a", new_string: "b" });
  assert.deepEqual([edit.action, edit.target, edit.preview], ["edit", "src/a.ts", "@@ line 1 @@\n-a\n+b"]);
  assert.equal(p("Read", { file_path: "/work/app/.env" }).target, ".env");
  assert.equal(p("WebFetch", { url: "https://x.com" }).action, "connector");
});

test("Claude Code runs with the user's approval, our tools, and its own conversation id", async (t) => {
  const usage = { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 1, cache_creation_input_tokens: 0 };
  const decisions: unknown[] = [];
  let options: any;
  const fake = ((params: any) => {
    options = params.options;
    return (async function* () {
      const reader = params.prompt[Symbol.asyncIterator]();
      assert.equal((await reader.next()).value.message.content, "hello");
      yield { type: "system", subtype: "init", session_id: "claude-1" };
      yield { type: "assistant", parent_tool_use_id: null, message: { model: "claude", content: [{ type: "tool_use", id: "u1", name: "Bash", input: { command: "ls" } }] } };
      decisions.push(await params.options.canUseTool("Bash", { command: "ls" }, { toolUseID: "u1" }));
      yield { type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "u1", content: "a.txt" }] } };
      yield { type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text: "Done" } } };
      yield { type: "result", subtype: "success", is_error: false, result: "Done", usage, modelUsage: { "claude-opus-5-5": {} } };
      assert.equal((await reader.next()).done, true, "closed once everything was answered");
    })();
  }) as unknown as typeof query;

  const tool = defineTool({ name: "ours", description: "x", input: z.object({}), prepare: async () => ({ proposal: { action: "dns", target: "a", preview: "", reversible: true }, execute: async () => "ok" }) });
  process.env.VERY_SECRET_KEY = "x";
  t.after(() => { delete process.env.VERY_SECRET_KEY; });
  const { value, events, asked, external } = await host(t, "deny", { tools: () => [tool] });
  const result = await new ClaudeCodeRunner(value, "/bin/claude", fake).send("hello");
  assert.deepEqual([result.status, result.text, external()], ["completed", "Done", "claude-1"]);
  assert.equal(asked[0]?.target, "ls");
  assert.deepEqual(decisions, [{ behavior: "deny", message: "The user denied this." }]);
  assert.ok(options.mcpServers.specialise);
  assert.ok(!("VERY_SECRET_KEY" in options.env));
  assert.deepEqual(events.filter(({ type }) => type !== "state").map(({ type }) => type), [
    "run_started", "tool_requested", "tool_started", "approval_requested", "approval_resolved", "tool_finished", "text", "model_answered", "run_finished",
  ]);
});

test("Claude Code without a sign-in says how to fix it", async (t) => {
  const fake = (() => (async function* () { throw new Error("Claude Code returned an error result: Not logged in · Please run /login"); })()) as unknown as typeof query;
  const { value } = await host(t);
  const result = await new ClaudeCodeRunner(value, "/bin/claude", fake).send("hello");
  assert.equal(result.status, "failed");
  assert.match(result.detail ?? "", /claude auth login/);
});
