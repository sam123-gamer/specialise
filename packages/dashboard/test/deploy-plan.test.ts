import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { writeFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { startApp } from "../server/app.ts";
import { folder, FakeKeys, signUp } from "./helpers.ts";

test("deployment preflight requires an open folder and returns only file names", async t => {
  const path = await realpath(await folder(t));
  execFileSync("git", ["init", "-q"], { cwd: path });
  await writeFile(join(path, "index.html"), "private contents");
  await writeFile(join(path, ".env"), "private contents");
  const mail: { text: string }[] = [];
  const app = await startApp({
    database: ":memory:", keys: new FakeKeys(), settings: { connected: [], values: {} },
    settingsPath: join(path, "settings"), port: 0, secret: "test-key", web: path, printMail: (email) => void mail.push(email),
  });
  t.after(() => app.close());
  const session = await signUp(`http://127.0.0.1:${app.port}`, "test-key", mail);
  const call = (name: string, input: unknown) => fetch(`http://127.0.0.1:${app.port}/api/${name}`, {
    method: "POST", headers: { authorization: "Bearer test-key", "x-specialise-session": session }, body: JSON.stringify(input),
  });
  assert.equal((await call("deployPlan", { folder: path })).ok, false);
  assert.equal((await call("addProject", { path })).ok, true);
  const response = await call("deployPlan", { folder: path });
  assert.deepEqual(await response.json(), { folder: path, paths: ["index.html"], left: [".env"] });
});
