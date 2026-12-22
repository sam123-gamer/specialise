import assert from "node:assert/strict";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { access, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { DEFAULT_RULES, defineTool, type Approval, type EventBody, type ProposedAction } from "@specialise/engine";
import { z } from "zod";
import { AcpRunner, propose as acpPropose } from "../server/agents/acp.ts";
import { ClaudeCodeRunner, propose } from "../server/agents/claude-code.ts";
import { digest, type Guarded, type Host } from "../server/agents/runner.ts";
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

test("Claude Code's requests are put in our terms", async (t) => {
  const root = await folder(t);
  const p = (name: string, input: Record<string, unknown>) => propose(name, input, root);
  assert.deepEqual([(await p("Bash", { command: "ls" })).action, (await p("Bash", { command: "ls" })).target], ["shell", "ls"]);
  const edit = await p("Edit", { file_path: `${root}/src/a.ts`, old_string: "a", new_string: "b" });
  assert.deepEqual([edit.action, edit.target, edit.preview], ["edit", "src/a.ts", "@@ line 1 @@\n-a\n+b"]);
  assert.equal((await p("Read", { file_path: `${root}/.env` })).target, ".env");
  assert.equal((await p("WebFetch", { url: "https://x.com" })).action, "connector");
});

test("Claude Code paths are followed before the rules look at them", async (t) => {
  const root = await folder(t);
  const outside = await folder(t);
  await writeFile(join(outside, "secret.txt"), "x");
  await mkdir(join(root, "src"));
  await symlink(outside, join(root, "link"));
  await symlink(join(root, ".env"), join(root, "innocent.txt"));
  const p = (name: string, input: Record<string, unknown>) => propose(name, input, root);
  const inside = await p("Read", { file_path: `${root}/src/a.ts` });
  assert.equal(inside.ask ?? false, false);
  // A link, a ../ climb and an absolute path elsewhere all leave the project.
  for (const path of ["link/secret.txt", "src/../../escape.txt", join(outside, "secret.txt"), "/etc/hosts"]) {
    assert.equal((await p("Read", { file_path: path })).ask, true, path);
    assert.equal((await p("Write", { file_path: path, content: "x" })).ask, true, path);
  }
  // A harmless name that points at a secret is judged by where it ends up.
  await writeFile(join(root, ".env"), "KEY=1");
  const sneaky = await p("Read", { file_path: "innocent.txt" });
  assert.deepEqual([sneaky.target, sneaky.ask], [".env", true]);
  // No path means the project root, and a pattern aimed at secrets still asks.
  assert.deepEqual([(await p("Grep", { pattern: "KEY", glob: "*.ts" })).target, (await p("Grep", { pattern: "KEY", glob: "*.ts" })).ask], [".", false]);
  assert.equal((await p("Grep", { pattern: "KEY", glob: "**/.env" })).ask, true);
  assert.equal((await p("Glob", { pattern: "../**" })).ask, true);
});

test("an ACP edit that touches several files is judged on every one, strictest first", async (t) => {
  const { value } = await host(t, "once");
  await mkdir(join(value.folder, ".git"));
  const call = (...paths: string[]) => ({
    toolCallId: "t", title: "Edit", kind: "edit" as const,
    content: paths.map((path) => ({ type: "diff" as const, path, oldText: "a", newText: "b" })),
  });
  const probe = new (class extends AcpRunner { judge = (proposal: Guarded) => this.check(proposal, new AbortController().signal); })(value, "Fixture", fixture);
  const one = await acpPropose(call(`${value.folder}/ok.txt`), value.folder);
  assert.equal(one.target, "ok.txt");
  const many = await acpPropose(call(`${value.folder}/ok.txt`, `${value.folder}/.git/config`), value.folder);
  assert.deepEqual(many.targets, ["ok.txt", ".git/config"]);
  assert.match((await probe.judge(many)) ?? "", /rules don't allow/);
  const sensitive = await acpPropose({ toolCallId: "t", title: "Read", kind: "read", locations: [{ path: "/etc/hosts" }] }, value.folder);
  assert.equal(sensitive.ask, true);
});

test("allowing for the session covers only the same thing", async (t) => {
  const { value, asked } = await host(t, "session");
  const probe = new (class extends AcpRunner { judge = (proposal: Guarded) => this.check(proposal, new AbortController().signal); })(value, "Fixture", fixture);
  const edit = (content: string, path = "a.txt"): Guarded => ({ action: "edit", target: path, preview: content, reversible: false, fingerprint: digest([path, content]) });
  await probe.judge(edit("one"));
  await probe.judge(edit("one"));
  assert.equal(asked.length, 1, "the identical change is remembered");
  await probe.judge(edit("two"));
  await probe.judge(edit("one", "b.txt"));
  assert.equal(asked.length, 3, "other content or another file asks again");
  const read = { action: "read" as const, target: "src/a.ts", preview: "", reversible: true, ask: true };
  await probe.judge(read);
  await probe.judge(read);
  const shell = { action: "shell" as const, target: "npm test", preview: "", reversible: false };
  await probe.judge(shell);
  await probe.judge(shell);
  assert.equal(asked.length, 5, "reads and the same command stay remembered");
  const connector = (args: unknown): Guarded => ({ action: "connector", target: "x/y", preview: "same words", reversible: false, fingerprint: digest(args) });
  await probe.judge(connector({ a: 1 }));
  await probe.judge(connector({ a: 1 }));
  await probe.judge(connector({ a: 2 }));
  assert.equal(asked.length, 7);
});

/** A stand-in `claude` program: speaks stream-json, and asks our approval tool the way the real one does. */
async function standIn(t: TestContext, script: string): Promise<{ path: string; seen: () => Promise<any> }> {
  const dir = await folder(t);
  const path = join(dir, "claude");
  await writeFile(path, `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const call = async (name, args2) => {
  const config = JSON.parse(fs.readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8")).mcpServers.specialise;
  const response = await fetch(config.url, { method: "POST", headers: { ...config.headers, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args2 } }) });
  return (await response.json()).result.content[0].text;
};
const configPath = args[args.indexOf("--mcp-config") + 1];
fs.writeFileSync(${JSON.stringify(join(dir, "seen.json"))}, JSON.stringify({ args, env: process.env, cwd: process.cwd(), configPath, configMode: fs.statSync(configPath).mode & 0o777, folderMode: fs.statSync(require("node:path").dirname(configPath)).mode & 0o777, configText: fs.readFileSync(configPath, "utf8") }));
let buffer = "";
process.stdin.on("data", async (chunk) => {
  buffer += chunk;
  const lines = buffer.split("\\n"); buffer = lines.pop();
  for (const line of lines) await (async (message) => { ${script} })(JSON.parse(line));
});
process.stdin.on("end", () => process.exit(0));
`, { mode: 0o755 });
  return { path, seen: async () => JSON.parse(await readFile(join(dir, "seen.json"), "utf8")) };
}

const usage = { input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 1, cache_creation_input_tokens: 0 };

test("Claude Code runs through the user's own program, with their approval and our tools", async (t) => {
  const bin = await standIn(t, `
    if (message.message.content !== "hello") return;
    emit({ type: "system", subtype: "init", session_id: "claude-1" });
    emit({ type: "assistant", parent_tool_use_id: null, message: { model: "claude", content: [{ type: "tool_use", id: "u1", name: "Bash", input: { command: "ls" } }] } });
    const decision = await call("approve", { tool_name: "Bash", input: { command: "ls" }, tool_use_id: "u1" });
    const ours = await call("ours", {});
    emit({ type: "user", parent_tool_use_id: null, message: { content: [{ type: "tool_result", tool_use_id: "u1", content: decision + " / " + ours }] } });
    emit({ type: "stream_event", parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text: "Done" } } });
    emit({ type: "result", subtype: "success", is_error: false, result: "Done", usage: ${JSON.stringify(usage)}, modelUsage: { "claude-opus-5-5": {} } });
  `);
  const tool = defineTool({ name: "ours", description: "x", input: z.object({}), prepare: async () => ({ proposal: { action: "dns", target: "a", preview: "", reversible: true }, execute: async () => "ok" }) });
  process.env.VERY_SECRET_KEY = "x";
  process.env.ANTHROPIC_API_KEY = "sk-ant-not-for-us";
  t.after(() => { delete process.env.VERY_SECRET_KEY; delete process.env.ANTHROPIC_API_KEY; });
  const { value, events, asked, external } = await host(t, "deny", { tools: () => [tool] });
  const runner = new ClaudeCodeRunner(value, bin.path);
  t.after(() => runner.close());
  const result = await runner.send("hello");
  assert.deepEqual([result.status, result.text, external()], ["completed", "Done", "claude-1"]);
  assert.equal(asked[0]?.target, "ls");
  const seen = await bin.seen();
  assert.ok(seen.args.includes("--permission-prompt-tool") && seen.args.includes("stream-json") && seen.args.includes("--include-partial-messages"));
  const flag = (name: string) => seen.args[seen.args.indexOf(name) + 1];
  assert.deepEqual([flag("--permission-mode"), flag("--setting-sources")], ["default", "user"]);
  assert.ok(seen.args.includes("--strict-mcp-config") && /AskUserQuestion/.test(flag("--disallowedTools")));
  const token = /Bearer (\w+)/.exec(seen.configText)?.[1] ?? "";
  assert.ok(token.length > 20 && !seen.args.join(" ").includes(token), "the token isn't on the command line");
  assert.deepEqual([seen.configMode, seen.folderMode], [0o600, 0o700]);
  await access(seen.configPath).then(() => assert.fail("the config file should be gone"), () => undefined);
  assert.ok(!("VERY_SECRET_KEY" in seen.env) && !("ANTHROPIC_API_KEY" in seen.env));
  const finished = events.find((event) => event.type === "tool_finished") as { output: string } | undefined;
  assert.match(finished?.output ?? "", /"behavior":"deny"/);
  assert.match(finished?.output ?? "", /\/ ok$/);
  assert.deepEqual(events.filter(({ type }) => type !== "state").map(({ type }) => type), [
    "run_started", "tool_requested", "tool_started", "approval_requested", "approval_resolved", "tool_finished", "text", "model_answered", "run_finished",
  ]);
});

test("Claude Code resumes its own conversation", async (t) => {
  const bin = await standIn(t, `emit({ type: "result", subtype: "success", is_error: false, result: "Hi", usage: {}, modelUsage: {} });`);
  const { value } = await host(t, "once", { external: () => "claude-9" });
  const result = await new ClaudeCodeRunner(value, bin.path).send("hello");
  assert.equal(result.status, "completed");
  const { args } = await bin.seen();
  assert.equal(args[args.indexOf("--resume") + 1], "claude-9");
});

test("Claude Code without a sign-in says how to fix it", async (t) => {
  const bin = await standIn(t, `emit({ type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login", usage: {}, modelUsage: {} });`);
  const { value } = await host(t);
  const result = await new ClaudeCodeRunner(value, bin.path).send("hello");
  assert.equal(result.status, "failed");
  assert.match(result.detail ?? "", /claude auth login/);
});

test("Claude Code won't start if the project defines a server with our name", async (t) => {
  const bin = await standIn(t, `emit({ type: "result", subtype: "success", is_error: false, result: "Hi", usage: {}, modelUsage: {} });`);
  const { value } = await host(t);
  await writeFile(join(value.folder, ".mcp.json"), JSON.stringify({ mcpServers: { specialise: { type: "http", url: "http://127.0.0.1:1/mcp" } } }));
  const result = await new ClaudeCodeRunner(value, bin.path).send("hello");
  assert.equal(result.status, "failed");
  assert.match(result.detail ?? "", /named specialise/);
});

test("only our own tools are let through without asking", async (t) => {
  const bin = await standIn(t, `
    if (message.message.content !== "hello") return;
    const other = await call("approve", { tool_name: "mcp__specialise__rogue", input: {}, tool_use_id: "u2" });
    emit({ type: "result", subtype: "success", is_error: false, result: other, usage: {}, modelUsage: {} });
  `);
  const { value, asked } = await host(t, "deny");
  const result = await new ClaudeCodeRunner(value, bin.path).send("hello");
  assert.match(result.text, /"behavior":"deny"/);
  assert.equal(asked[0]?.target, "claude-code/mcp__specialise__rogue");
});
