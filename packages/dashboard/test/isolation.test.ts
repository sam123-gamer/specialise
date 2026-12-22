import {test} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {shellLaunch, supportsIsolation} from "@specialise/engine";
import {folder} from "./helpers.ts";

test("blocked shell refuses launch", () => assert.throws(() => shellLaunch("pwd", "/", "blocked"), /disabled/));
test("macOS read-only shell can read project files but cannot create one", {skip: !supportsIsolation()}, async t => {
  const cwd = await folder(t);
  writeFileSync(join(cwd,"sample"),"allowed");
  const { executable, args } = shellLaunch("cat sample; touch denied",cwd,"readonly");
  const child = spawnSync(executable,args,{cwd,encoding:"utf8"});
  assert.equal(child.stdout,"allowed",child.stderr);
  assert.notEqual(child.status,0);
  assert.equal(existsSync(join(cwd,"denied")),false);
});
