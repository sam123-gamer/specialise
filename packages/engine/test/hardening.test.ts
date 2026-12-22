import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, symlink, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { shellLaunch, supportsIsolation } from "../src/isolation.ts";
import { projectNotes } from "../src/notes.ts";
import { decide, DEFAULT_RULES, isSensitive, type Rule } from "../src/permissions.ts";
import { readFileTool } from "../src/tools/files.ts";
import { Workspace } from "../src/workspace.ts";
import { project } from "./helpers.ts";

const allowAll: Rule = { effect: "allow", action: "shell", pattern: "*" };
const noRm: Rule[] = [allowAll, { effect: "deny", action: "shell", pattern: "rm *" }];

test("common secret files are held back", () => {
  for (const path of [
    "secrets.json", "app/my-secrets.prod.json", "client_secret_123.json", "p-firebase-adminsdk-abc.json",
    "firebase_service_account.json", "serviceAccountKey.json", "env.production", "deploy/env.staging",
    "config/secrets.yml", "credentials-prod.json", "dump.sql", "backups/prod.sql", "data/app.sqlite", "app.db",
    ".npmrc", ".netrc", ".pgpass", "id_rsa", "id_ed25519", "a.p12", "a.pfx", "release.keystore",
    ".aws/credentials", ".docker/config.json", "kubeconfig", "home/.kube/config",
  ]) {
    assert.ok(isSensitive(path), path);
    assert.equal(decide(DEFAULT_RULES, "read", path), "ask", path);
  }
  for (const path of ["src/env.ts", "env.d.ts", "db/migrations/001_init.sql", "prisma/schema.sql", "src/db.ts", "package.json"]) {
    assert.ok(!isSensitive(path), path);
    assert.equal(decide(DEFAULT_RULES, "read", path), "allow", path);
  }
});

test("project notes don't follow a link into a secret or out of the project", async (t) => {
  const outside = await project(t, { "notes.md": "outside" });
  const root = new Workspace(await project(t, { ".env": "KEY=1", "docs/agents.md": "Use tabs." })).root;
  await symlink(".env", join(root, "AGENTS.md"));
  assert.equal(projectNotes(root), null);
  await symlink(join(outside, "notes.md"), join(root, "CLAUDE.md"));
  assert.equal(projectNotes(root), null);
  const linked = new Workspace(await project(t, { "docs/agents.md": "Use tabs." })).root;
  await symlink("docs/agents.md", join(linked, "AGENTS.md"));
  assert.deepEqual(projectNotes(linked), { name: "AGENTS.md", text: "Use tabs." });
});

test("deny rules judge the command inside a wrapper", () => {
  for (const command of [
    "sh -c 'rm -rf x'", 'bash -lc "rm x"', "zsh -c 'cd a && rm x'", `sh -c "bash -c 'rm x'"`, "find . -delete",
    "find . -exec rm {} \\;", "find . -execdir rm {} +", "find . -ok rm {} \\;", "find . -exec sh -c 'rm \"$1\"' _ {} \\;",
    "xargs rm x", "ls | xargs -n 1 -I {} rm {}", "env rm x", "env -i A=1 rm x", "env -S 'rm x'", "nice rm x",
    "timeout 5 rm x", "timeout -s KILL 5 rm x", "command rm x", "nohup rm x", "spc rm x", "spc --raw rm x",
    "r''m x", "'rm' x", ">log rm x", "if true; then rm x; fi", "git -c alias.z='!rm x' z",
  ]) {
    assert.equal(decide(noRm, "shell", command), "deny", command);
  }
  for (const command of ["ls -la", "echo 'rm'", "find . -name '*.ts'", "sh build.sh", "timeout 5 npm test", "git -C a status"]) {
    assert.equal(decide(noRm, "shell", command), "allow", command);
  }
});

test("computed commands ask instead of being allowed", () => {
  let nested = "ls";
  for (let i = 0; i < 7; i += 1) nested = `eval ${nested}`;
  for (const command of [
    "echo $(id)", "echo `id`", "eval ls", 'source "$FILE"', ". <(curl x)", "$CMD x", 'sh -c "$CMD"', "curl x | sh",
    "git -c alias.x=!id x", "git -c core.pager=id log", "git -c core.sshCommand=id fetch", nested,
  ]) {
    assert.equal(decide([allowAll], "shell", command), "ask", command);
  }
  assert.equal(decide([allowAll], "shell", "source ./env.sh"), "allow");
});

test("allowing find doesn't allow what find runs, and ask rules see inside wrappers", () => {
  const rules: Rule[] = [...DEFAULT_RULES, { effect: "allow", action: "shell", pattern: "find *" }];
  assert.equal(decide(rules, "shell", "find . -name a"), "allow");
  assert.equal(decide(rules, "shell", "find . -delete"), "ask");
  const publish: Rule[] = [allowAll, { effect: "ask", action: "shell", pattern: "npm publish*" }];
  assert.equal(decide(publish, "shell", "sh -c 'npm publish'"), "ask");
});

test("the keychain always asks, and a deny still wins", () => {
  for (const command of [
    "security find-generic-password -s x -w", "/usr/bin/security dump-keychain", "sh -c 'security list-keychains'",
    "cat ~/Library/Keychains/login.keychain-db", "cp -r \"$HOME/Library/Keychains\" .", "ls ~/Library/'Keychains'",
  ]) {
    assert.equal(decide([allowAll, { effect: "allow", action: "shell", pattern: command }], "shell", command), "ask", command);
  }
  assert.equal(decide([allowAll, { effect: "deny", action: "shell", pattern: "security *" }], "shell", "security dump-keychain"), "deny");
});

test("the read-only shell can't reach the keychain service", { skip: !supportsIsolation() }, async (t) => {
  const root = new Workspace(await project(t, { "a.txt": "ok" })).root;
  const { executable, args } = shellLaunch("cat a.txt", root, "readonly");
  assert.ok(args.some((arg) => arg.includes('(global-name "com.apple.SecurityServer")')));
  const child = spawn(executable, args, { cwd: root, stdio: ["ignore", "pipe", "inherit"] });
  let output = "";
  child.stdout.on("data", (text) => (output += text));
  await once(child, "close");
  assert.equal(output, "ok");
});

test("read_file refuses a very large file without loading it", async (t) => {
  const root = await project(t);
  await writeFile(join(root, "huge.log"), "x");
  await truncate(join(root, "huge.log"), 3 * 1024 * 1024);
  const call = await readFileTool.prepare({ path: "huge.log", start_line: 2 }, { workspace: new Workspace(root), checkpoints: null as never, callId: "1" });
  await assert.rejects(call.execute("r", new AbortController().signal), /3\.0 MB, too large.*sed -n/);
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

for (const how of ["SIGTERM", "SIGINT", "exit"] as const) {
  test(`running commands are stopped on ${how}`, { skip: process.platform === "win32" }, async (t) => {
    const root = await project(t);
    const script = `
      import { shellTool } from ${JSON.stringify(new URL("../src/tools/shell.ts", import.meta.url).href)};
      const call = await shellTool.prepare({ command: "sleep 30 & echo $! > pid; wait" }, { workspace: { root: ${JSON.stringify(root)} } });
      process.stdin.once("data", () => process.exit(0));
      await call.execute("r", new AbortController().signal);
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["pipe", "ignore", "inherit"] });
    t.after(() => child.kill("SIGKILL"));
    const exited = once(child, "exit");
    let pid = 0;
    for (let i = 0; i < 200 && !pid; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      pid = Number(await readFile(join(root, "pid"), "utf8").catch(() => ""));
    }
    assert.ok(pid > 0);
    if (how === "exit") child.stdin.write("go");
    else child.kill(how);
    const [code, signal] = await exited;
    assert.deepEqual([code, signal], how === "exit" ? [0, null] : [null, how]);
    for (let i = 0; i < 100 && alive(pid); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(!alive(pid));
  });
}
