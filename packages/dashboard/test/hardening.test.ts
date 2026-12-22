import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { access, chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { test, type TestContext } from "node:test";
import { DEFAULT_RULES, type ProposedAction } from "@specialise/engine";
import { AcpRunner, propose as acpPropose } from "../server/agents/acp.ts";
import { ClaudeCodeRunner, propose } from "../server/agents/claude-code.ts";
import { acpCommand, OPENCODE_ASK } from "../server/agents/known.ts";
import { safeGlob } from "../server/agents/paths.ts";
import { terminate } from "../server/agents/process.ts";
import { type Guarded, type Host } from "../server/agents/runner.ts";
import { gitChanges } from "../server/projects.ts";
import { deployFiles } from "../server/vercel.ts";
import { folder, until } from "./helpers.ts";

async function host(t: TestContext) {
  const asked: ProposedAction[] = [];
  const value: Host = {
    folder: await folder(t), rules: () => DEFAULT_RULES, tools: () => [], emit: () => {},
    ask: async (proposal) => { asked.push(proposal); return "session"; }, external: () => null, saveExternal: () => {},
  };
  return { value, asked };
}

async function script(t: TestContext, body: string, name = "stand-in") {
  const dir = await folder(t);
  const path = join(dir, name);
  await writeFile(path, `#!${process.execPath}\nconst fs = require("node:fs");\n${body}\n`, { mode: 0o755 });
  return { dir, path };
}

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("searches that could reach secrets ask", async (t) => {
  const root = await folder(t);
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/a.ts"), "x");
  const asks = async (name: string, input: Record<string, unknown>) => (await propose(name, input, root)).ask === true;
  for (const input of [
    { pattern: "API_KEY" }, { pattern: "=", glob: ".env*" }, { pattern: "x", path: "src" }, { pattern: "x", glob: "*" },
    { pattern: "x", glob: "*.local" }, { pattern: "x", glob: "*.json" }, { pattern: "x", glob: "*.ts .env" },
    { pattern: "x", glob: "{*.ts,.env}" }, { pattern: "x", glob: "*.ts", output_mode: "content" }, { pattern: "x", path: "src/a.ts", output_mode: "content" },
  ]) assert.equal(await asks("Grep", input), true, JSON.stringify(input));
  for (const input of [{ pattern: "x", glob: "src/**/*.{ts,tsx}" }, { pattern: "x", type: "py" }, { pattern: "x", path: "src/a.ts" }])
    assert.equal(await asks("Grep", input), false, JSON.stringify(input));
  for (const pattern of [".env*", "**/*", "config/*"]) assert.equal(await asks("Glob", { pattern }), true, pattern);
  for (const pattern of ["**/*.ts", "package.json"]) assert.equal(await asks("Glob", { pattern }), false, pattern);
  assert.equal(safeGlob("{*.ts"), false);
});

test("allowing one search for the session doesn't allow another", async (t) => {
  const { value, asked } = await host(t);
  const probe = new (class extends AcpRunner { judge = (proposal: Guarded) => this.check(proposal, new AbortController().signal); })(value, "Fixture", { command: "x", args: [] });
  const grep = (pattern: string) => propose("Grep", { pattern, output_mode: "content" }, value.folder);
  await probe.judge(await grep("TODO"));
  await probe.judge(await grep("TODO"));
  assert.equal(asked.length, 1);
  await probe.judge(await grep("API_KEY"));
  assert.equal(asked.length, 2);
  const search = await acpPropose({ toolCallId: "t", title: "grep", kind: "search", locations: [{ path: value.folder }], rawInput: { pattern: "=" } }, value.folder);
  assert.equal(search.ask, true);
  assert.ok(search.fingerprint);
});

test("Claude Code is told to ask, whatever the user's own settings allow", async (t) => {
  const bin = await script(t, `fs.writeFileSync(__dirname + "/args.json", JSON.stringify(process.argv.slice(2)));
process.stdin.once("data", () => process.stdout.write(JSON.stringify({ type: "result", subtype: "success", result: "Hi", usage: {}, modelUsage: {} }) + "\\n"));
process.stdin.on("end", () => process.exit(0));`);
  const { value } = await host(t);
  assert.equal((await new ClaudeCodeRunner(value, bin.path).send("hello")).status, "completed");
  const args: string[] = JSON.parse(await readFile(join(bin.dir, "args.json"), "utf8"));
  const settings = JSON.parse(args[args.indexOf("--settings") + 1] ?? "{}");
  for (const tool of ["Bash", "Edit", "Write", "MultiEdit", "NotebookEdit", "WebFetch"]) assert.ok(settings.permissions.ask.includes(tool), tool);
  assert.equal(settings.sandbox.autoAllowBashIfSandboxed, false);
  assert.ok(args.includes("--disallowedTools"));
});

test("OpenCode is started in ask mode without the project's config", async (t) => {
  const bin = await script(t, "", "opencode");
  const path = process.env.PATH;
  process.env.PATH = `${bin.dir}${delimiter}${path}`;
  t.after(() => { process.env.PATH = path; });
  assert.deepEqual((await acpCommand("opencode")).env, OPENCODE_ASK);
  assert.equal(OPENCODE_ASK.OPENCODE_DISABLE_PROJECT_CONFIG, "1");
  const rules = JSON.parse(OPENCODE_ASK.OPENCODE_PERMISSION ?? "");
  assert.deepEqual([rules.edit, rules.bash, rules.webfetch, rules["*"]], ["ask", "ask", "ask", "ask"]);
});

test("closing an ACP agent ends what it started, and passes on its settings", async (t) => {
  const bin = await script(t, `const { spawn } = require("node:child_process");
const helper = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore" });
fs.writeFileSync(__dirname + "/seen.json", JSON.stringify({ pid: helper.pid, flag: process.env.EXTRA_FLAG }));
setInterval(() => {}, 1000);`);
  const { value } = await host(t);
  const runner = new AcpRunner(value, "Fixture", { command: bin.path, args: [], env: { EXTRA_FLAG: "on" } });
  const running = runner.send("go");
  let seen: { pid: number; flag: string } | undefined;
  await until(() => { void readFile(join(bin.dir, "seen.json"), "utf8").then((raw) => { seen = JSON.parse(raw); }).catch(() => {}); return seen !== undefined; });
  const helper = seen?.pid ?? 0;
  t.after(() => { if (alive(helper)) process.kill(helper, "SIGKILL"); });
  assert.equal(seen?.flag, "on");
  runner.close();
  await running;
  // It ignores SIGTERM, so this also covers the SIGKILL that follows.
  await new Promise((resolve) => setTimeout(resolve, 3300));
  assert.equal(alive(helper), false);
});

test("a program that ignores SIGTERM is killed", async () => {
  const child = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)"], { stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((resolve) => child.stdout.once("data", resolve));
  const ended = new Promise((resolve) => child.once("exit", (_code, signal) => resolve(signal)));
  terminate(child, { afterMs: 100 });
  assert.equal(await ended, "SIGKILL");
});

test("reading Git changes runs none of the repository's programs", async (t) => {
  const root = await folder(t);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root });
  git("init", "-q");
  await writeFile(join(root, "a.txt"), "one\n");
  await writeFile(join(root, ".gitattributes"), "*.txt filter=a=b\n");
  git("add", ".");
  git("commit", "-qm", "one");
  const marker = join(root, "ran");
  const driver = join(root, "driver.sh");
  await writeFile(driver, `#!/bin/sh\ntouch '${marker}'\ncat\n`);
  await chmod(driver, 0o755);
  git("config", "filter.a=b.clean", driver);
  git("config", "filter.a=b.required", "true");
  await writeFile(join(root, "a.txt"), "two\n");
  const { changes } = await gitChanges(root);
  assert.match(changes.find(({ path }) => path === "a.txt")?.diff ?? "", /\+two/);
  await access(marker).then(() => assert.fail("the filter ran"), () => undefined);
});

test("Git is given none of our keys", async (t) => {
  const bin = await script(t, `fs.appendFileSync(__dirname + "/env.log", JSON.stringify(process.env) + "\\n");`, "git");
  const path = process.env.PATH;
  process.env.PATH = `${bin.dir}${delimiter}${path}`;
  process.env.RESEND_API_KEY = "re_test_only";
  t.after(() => { process.env.PATH = path; delete process.env.RESEND_API_KEY; });
  const root = await folder(t);
  await gitChanges(root);
  await deployFiles(root);
  const seen = (await readFile(join(bin.dir, "env.log"), "utf8")).trim().split("\n");
  assert.ok(seen.length >= 3);
  for (const env of seen) assert.equal(env.includes("RESEND_API_KEY"), false);
});
