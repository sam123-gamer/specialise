import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { recordOptimization } from "@specialise/engine";
import { classify, filter } from "../src/saver/filters.ts";
import { reply, rewrite } from "../src/saver/hook.ts";
import { init } from "../src/saver/init.ts";
import { summary } from "../src/saver/gain.ts";

const saver = join(import.meta.dirname, "../src/saver/index.ts");
const f = (command: string, text: string, ok = true) => {
  const [name = "", ...args] = command.split(" ");
  return filter(name, args, text, ok);
};
const many = (n: number, line: (i: number) => string) => Array.from({ length: n }, (_, i) => line(i)).join("\n") + "\n";

test("git log becomes one line per commit, and other formats pass through", () => {
  const log = `commit ${"a".repeat(40)} (HEAD -> main)\nAuthor: Sam <s@example.com>\nDate:   Tue Dec 22 10:00:00 2026 +0530\n\n    Fix it\n    \n    More detail\n\ncommit ${"b".repeat(40)}\nAuthor: Sam <s@example.com>\nDate:   Mon Dec 21 10:00:00 2026 +0530\n\n    Start\n`;
  assert.equal(f("git log", log), "aaaaaaaa (HEAD -> main) Dec 22 2026 Sam: Fix it (+1 body lines)\nbbbbbbbb Dec 21 2026 Sam: Start\n");
  const patch = log + "diff --git a/x b/x\n";
  assert.equal(f("git log -p", patch), patch);
});

test("ls and tree cap long listings per folder and keep short ones", () => {
  const short = "a\nb\n";
  assert.equal(f("ls", short), short);
  const out = f("ls -R", "one:\n" + many(100, i => "file" + i) + "\ntwo:\nx\n");
  assert.match(out, /more lines of 101/);
  assert.match(out, /file99\n\ntwo:\nx\n/);
  assert.match(f("tree", many(400, i => "├── f" + i) + "3 directories, 400 files\n"), /400 files\n$/);
  const failed = many(100, i => "file" + i);
  assert.equal(f("ls", failed, false), failed);
});

test("find groups by folder with counts; -exec output is left alone", () => {
  const paths = many(60, i => `src/${i % 2 ? "a" : "b"}/file${i}.ts`);
  const out = f("find src", paths);
  assert.match(out, /^60 paths in 2 folders\nsrc\/b\/ \(30\): file0\.ts/);
  assert.match(out, /\+10 more/);
  assert.equal(f("find . -exec wc {} +", paths), paths);
});

test("grep groups by file, keeps every line number, and keeps unsure output", () => {
  const out = f("grep -rn export src", many(20, i => `src/long/path/file.ts:${i + 1}:      export const value${i} = 1;`));
  assert.match(out, /20 matches in 1 files\nsrc\/long\/path\/file\.ts \(20\)\n  1: export const value0/);
  assert.match(out, /\+12 more at lines 9,10,11,.*,20\n/);
  const unnumbered = many(20, i => `file.ts:export ${i}`);
  assert.equal(f("grep -r export .", unnumbered), unnumbered);
});

test("cat keeps both ends of a large file and any problem line between them", () => {
  const text = many(1000, i => (i === 500 ? "ERROR: disk full" : "line " + i));
  const out = f("cat big.log", text);
  assert.match(out, /lines 151-950 of 1000 omitted/);
  assert.match(out, /501: ERROR: disk full/);
  assert.match(out, /line 999\n$/);
  assert.equal(f("cat small", "x\ny\n"), "x\ny\n");
});

test("installs drop progress and funding noise and keep errors and the summary", () => {
  const out = f("npm install", "npm error code E404\n\nadded 5 packages, and audited 6 packages in 1s\n\n2 packages are looking for funding\n  run `npm fund` for details\n\n1 high severity vulnerability\n\nTo address all issues, run:\n  npm audit fix\n\nRun `npm audit` for details.\n");
  assert.equal(out, "npm error code E404\nadded 5 packages, and audited 6 packages in 1s\n1 high severity vulnerability\n");
  assert.equal(f("pnpm install", "Progress: resolved 1\rProgress: resolved 9\nDone in 2s\n"), "Done in 2s\n");
});

test("builds drop progress and keep errors, warnings and locations", () => {
  const out = f("cargo build", "   Compiling serde v1.0.0\nwarning: unused\n  --> src/main.rs:3:5\nerror[E0308]: mismatched types\n  --> src/lib.rs:9:1\n", false);
  assert.equal(out, "warning: unused\n  --> src/main.rs:3:5\nerror[E0308]: mismatched types\n  --> src/lib.rs:9:1\n");
  assert.equal(f("npx vite build", "transforming...\n✓ 40 modules transformed.\ndist/index.html 1 kB\n"), "dist/index.html 1 kB\n");
  const tsc = "src/a.ts(1,2): error TS2322: nope\n".repeat(2);
  assert.equal(f("npx tsc -p .", tsc, false), tsc);
});

test("test runners fold passes and keep every failure in full", () => {
  const failure = "✖ adds (2ms)\n  AssertionError: 1 !== 2\n      at test/a.test.ts:4:10\n";
  for (const [command, pass] of [
    ["npm test", "  ✔ works (1ms)"], ["npx vitest run", " ✓ src/a.test.ts (3 tests) 4ms"], ["npx jest", "  ✓ renders (2 ms)"],
    ["cargo test", "test tests::adds ... ok"], ["go test ./...", "=== RUN   TestA\n--- PASS: TestA (0.00s)"], ["pytest", "tests/test_a.py ....... [ 50%]"],
  ] as const) {
    const out = f(command, pass + "\n" + pass + "\n" + failure + "1 failed, 2 passed\n", false);
    assert.match(out, /passing lines folded/, command);
    assert.ok(out.includes(failure), command);
    assert.match(out, /1 failed, 2 passed/, command);
  }
  assert.equal(f("pytest", "E assert 1 == 2\n", false), "E assert 1 == 2\n");
});

test("docker tables are compacted only when the header is recognised", () => {
  const table = "CONTAINER ID   IMAGE          PORTS          NAMES\nabc123         nginx                         web\n";
  assert.equal(f("docker ps", table), "CONTAINER ID | IMAGE | PORTS | NAMES\nabc123 | nginx | - | web\n");
  assert.equal(f("docker ps --format x", "abc    nginx\n"), "abc    nginx\n");
});

test("diffs are never cut, and unknown commands keep error lines from the middle", () => {
  const diff = "diff --git a/x b/x\n" + many(2000, i => "+line " + i);
  assert.equal(f("git diff", diff), diff);
  const out = f("make", many(2000, i => (i === 1000 ? "src/x.c:7:1: error: boom" : "step " + i)));
  assert.match(out, /characters omitted/);
  assert.match(out, /src\/x\.c:7:1: error: boom/);
});

test("labels never carry arguments", () => {
  assert.deepEqual(classify("/usr/bin/git", ["-C", "/secret", "log", "--grep=token"]), { kind: "git log", label: "git log" });
  assert.deepEqual(classify("curl", ["-H", "Authorization: x"]), { kind: "other", label: "curl" });
});

test("hook rewrite table", () => {
  const table: [string, string?][] = [
    ["git status", "spc git status"],
    ["git status && ls -la", "spc git status && spc ls -la"],
    ["cd web || exit 1; npm test", "cd web || exit 1; spc npm test"],
    ["echo hi | grep h", "echo hi | spc grep h"],
    ["git log | head -5"],
    ["npm test 2>&1", "spc npm test 2>&1"],
    ["find . -name '*.ts' 2>/dev/null", "spc find . -name '*.ts' 2>/dev/null"],
    ['grep -rn "a && b; c | d" src', 'spc grep -rn "a && b; c | d" src'],
    ["ls\ngit diff --stat", "spc ls\nspc git diff --stat"],
    ["npm test -w @specialise/engine", "spc npm test -w @specialise/engine"],
    ["cat <<EOF\nls\nEOF"],
    ["cat a.txt > b"],
    ["ls >> log"],
    ["echo $(git status)"],
    ["(cd a && ls)"],
    ["spc git status"],
    ["rtk ls"],
    ["sudo ls"],
    ["ls && sudo reboot"],
    ["FOO=1 npm test"],
    ["for f in *; do cat $f; done"],
    ["ls & sleep 1"],
    ["find . -name x -delete"],
    ["tsc --watch"],
    ["git commit -m 'ls'"],
    ["vim notes.txt"],
    ["ls # list"],
    ["echo 'unclosed"],
    [""],
  ];
  for (const [input, expected] of table) assert.equal(rewrite(input), expected ?? input, JSON.stringify(input));
});

test("hook replies keep other input fields, stay silent otherwise and always exit 0", () => {
  const input = (command: string, tool = "Bash") => JSON.stringify({ tool_name: tool, tool_input: { command, timeout: 5 } });
  assert.deepEqual(JSON.parse(reply(input("ls"))).hookSpecificOutput, {
    hookEventName: "PreToolUse", permissionDecisionReason: "SPECIALISE token saver", updatedInput: { command: "spc ls", timeout: 5 },
  });
  for (const quiet of [input("vim x"), input("ls", "Read"), "not json", "", "null"]) assert.equal(reply(quiet), "");
  const child = spawnSync(process.execPath, ["-e", `import(${JSON.stringify(saver)}).then(m => m.hook("claude"))`], { input: "{broken", encoding: "utf8" });
  assert.equal(child.status, 0);
  assert.equal(child.stdout, "");
});

function home(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "spc-saver-"));
  const before = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR, XDG_DATA_HOME: process.env.XDG_DATA_HOME };
  process.env.HOME = dir;
  process.env.XDG_DATA_HOME = join(dir, "data");
  delete process.env.CLAUDE_CONFIG_DIR;
  t.mock.method(console, "log", () => {});
  t.after(() => {
    for (const [key, value] of Object.entries(before)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
    rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(dir, ".claude"));
  const file = join(dir, ".claude/settings.json");
  return { dir: join(dir, ".claude"), file, read: () => readFileSync(file, "utf8") };
}
const no = async () => false;
const yes = async () => true;
const json = (v: unknown) => JSON.stringify(v, null, 2) + "\n";
const spcGroup = { matcher: "Bash", hooks: [{ type: "command", command: "spc hook claude" }] };

test("init asks first, backs up, keeps other settings and runs once", async t => {
  const { dir, file, read } = home(t);
  const original = { model: "x", env: { A: "1" }, hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] } };
  writeFileSync(file, json(original));
  await init({ yes: false }, no);
  assert.equal(read(), json(original));
  await init({ yes: true }, no);
  assert.equal(read(), json({ ...original, hooks: { ...original.hooks, PreToolUse: [spcGroup] } }));
  const backups = readdirSync(dir).filter(n => n.includes("backup"));
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(join(dir, backups[0]!), "utf8"), json(original));
  const after = read();
  await init({ yes: true }, no);
  assert.equal(read(), after);
});

test("init keeps rtk unless replacing it is explicitly agreed", async t => {
  const { file, read } = home(t);
  const other = { type: "command", command: "guard" };
  const original = json({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "rtk hook claude" }, other] }] } });
  writeFileSync(file, original);
  await init({ yes: true }, yes);
  await init({ yes: false }, no);
  assert.equal(read(), original);
  await init({ yes: false }, yes);
  assert.deepEqual(JSON.parse(read()).hooks.PreToolUse, [{ matcher: "Bash", hooks: [other] }, spcGroup]);
});

test("init creates missing settings and refuses broken ones", async t => {
  const { file, read } = home(t);
  await init({ yes: true });
  assert.deepEqual(JSON.parse(read()), { hooks: { PreToolUse: [spcGroup] } });
  writeFileSync(file, "{oops");
  await assert.rejects(init({ yes: true }), /not valid JSON/);
  assert.equal(read(), "{oops");
});

test("gain summarises totals, commands and the last 7 days", t => {
  home(t);
  assert.match(summary(), /No savings recorded/);
  recordOptimization("tests", 9000, "x".repeat(1000), false, "npm test");
  recordOptimization("git log", 4000, "x".repeat(1000), false, "git log");
  recordOptimization("ls", 10, "x", false, "ls", Date.now() - 30 * 86_400_000);
  const out = summary();
  assert.match(out, /3 runs/);
  assert.match(out, /about 2,752 tokens/);
  assert.match(out, /Top 5 commands[\s\S]*npm test[\s\S]*git log/);
  assert.match(out.split("Last 7 days")[1]!, new RegExp(new Date().toISOString().slice(0, 10) + " +2 "));
});

test("run keeps exit status and reports a missing command", () => {
  const dir = mkdtempSync(join(tmpdir(), "spc-run-"));
  const go = (command: string, args: string[]) => spawnSync(process.execPath,
    ["-e", `import(${JSON.stringify(saver)}).then(m => m.run(${JSON.stringify(command)}, ${JSON.stringify(args)}, false))`],
    { encoding: "utf8", env: { ...process.env, XDG_DATA_HOME: dir } });
  try {
    assert.equal(go(process.execPath, ["-e", "process.exit(3)"]).status, 3);
    assert.equal(go("no-such-command-spc", []).status, 127);
    const binary = spawnSync(process.execPath, ["-e", `import(${JSON.stringify(saver)}).then(m => m.run("printf", ["\\\\377\\\\000a"], false))`], { env: { ...process.env, XDG_DATA_HOME: dir } });
    assert.deepEqual([...binary.stdout], [255, 0, 97]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("long diffs keep their start and every file name, and lockfiles fold to a count", async () => {
  const { gitDiff } = await import("../src/saver/filters.ts");
  const lock = "diff --git a/package-lock.json b/package-lock.json\nindex 1..2 100644\n--- a/package-lock.json\n+++ b/package-lock.json\n@@ -1,3 +1,3 @@\n-a\n+b\n-c\n+d\n";
  const code = "diff --git a/src/app.ts b/src/app.ts\nindex 1..2 100644\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-old\n+new\n";
  const small = gitDiff(code + lock);
  assert.match(small, /\+new/);
  assert.match(small, /lockfile: 4 changed lines folded/);
  assert.doesNotMatch(small, /^\+b$/m);
  const big = gitDiff(code + `diff --git a/big.txt b/big.txt\n@@ -1 +1 @@\n${"+line\n".repeat(20_000)}` + code.replaceAll("app.ts", "last.ts"));
  assert.ok(big.length < 45_000);
  assert.match(big, /Files changed \(3\): src\/app\.ts, big\.txt, src\/last\.ts/);
  assert.match(big, /spc --raw git diff/);
});
