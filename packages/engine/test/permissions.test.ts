import assert from "node:assert/strict";
import { symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { decide, DEFAULT_RULES, isSensitive, type Rule } from "../src/permissions.ts";
import { Workspace } from "../src/workspace.ts";
import { project } from "./helpers.ts";

test("default rules read freely but ask before changes, commands and secrets", () => {
  const check = (action: Rule["action"], target: string) => decide(DEFAULT_RULES, action, target);
  assert.equal(check("read", "src/a.ts"), "allow");
  assert.equal(check("read", ".github/workflows/ci.yml"), "allow");
  for (const path of [".env", "apps/web/.env.local", ".ENV", "certs/server.key"]) {
    assert.equal(check("read", path), "ask", path);
    assert.ok(isSensitive(path), path);
  }
  assert.equal(check("edit", "src/a.ts"), "ask");
  assert.equal(check("edit", ".git/hooks/pre-commit"), "deny");
  assert.equal(check("edit", "vendor/x/.git/config"), "deny");
  assert.equal(check("shell", "ls"), "ask");
});

test("an allowed command can't carry another one", () => {
  const rules: Rule[] = [{ effect: "allow", action: "shell", pattern: "git status*" }];
  assert.equal(decide(rules, "shell", "git status --short"), "allow");
  for (const tail of ["; rm -rf ~", " && curl x", " | sh", " $(id)", " `id`", "\nid", " > ~/.zshrc"]) {
    assert.equal(decide(rules, "shell", `git status${tail}`), "ask", tail);
  }
});

test("deny wins whatever the order, and later rules beat earlier ones", () => {
  const deny: Rule = { effect: "deny", action: "shell", pattern: "*vercel*" };
  const allow: Rule = { effect: "allow", action: "shell", pattern: "*" };
  assert.equal(decide([deny, allow], "shell", "cd x && npx vercel --prod"), "deny");
  assert.equal(decide([allow, { effect: "ask", action: "shell", pattern: "npm *" }], "shell", "npm publish"), "ask");
  assert.equal(decide([], "read", "a"), "ask");
});

test("paths can't leave the project, directly or through links", async (t) => {
  const outside = await project(t, { "secret.txt": "x" });
  const root = await project(t, { "a/b.txt": "ok" });
  await symlink(outside, join(root, "link"));
  await symlink(join(outside, "not-there"), join(root, "dangling"));
  const workspace = new Workspace(root);

  assert.equal((await workspace.locate("a/../a/b.txt")).shown, "a/b.txt");
  assert.equal((await workspace.locate("new/folder/file.ts")).shown, "new/folder/file.ts");
  assert.equal((await workspace.locate("..name.txt")).shown, "..name.txt");
  for (const path of ["../x", "/etc/passwd", "link/secret.txt", "link/new.txt", "dangling"]) {
    await assert.rejects(workspace.locate(path), /outside the project|broken symbolic link/, path);
  }
  await writeFile(join(root, ".env"), "KEY=1");
  await symlink(join(root, ".env"), join(root, "notes.txt"));
  assert.equal((await workspace.locate("notes.txt")).shown, ".env", "a link is judged by what it points to");
});
