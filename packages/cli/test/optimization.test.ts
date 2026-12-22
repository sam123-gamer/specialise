import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { compact } from "@specialise/engine";

test("compaction keeps failures, duplicate patch content and filenames", () => {
  assert.equal(compact("git status",'  (use "git restore ...")\nfile'),"file");
  assert.equal(compact("git diff","diff --git a/test b/test\nindex ab..bc 100644\n--- a/test\n+++ b/test\n+a\n+a\n+a\n"),"diff test\n+a\n+a\n+a\n");
  assert.equal(compact("tests","✔ example (1ms)\n".repeat(5)+"✖ failure"),"5 passing lines folded\n✖ failure");
});

test("explicit read-only cache matches exact args, counts hits, and clears", t => {
  const cwd = mkdtempSync(join(tmpdir(),"spc-snapshot-"));
  t.after(() => rmSync(cwd,{recursive:true,force:true}));
  const env = {...process.env, XDG_CACHE_HOME:cwd, XDG_DATA_HOME:cwd};
  assert.equal(spawnSync("git",["init"],{cwd}).status,0);
  const call = (...args:string[]) => spawnSync(process.execPath,[join(import.meta.dirname,"../src/spc.ts"),...args],{cwd,env,encoding:"utf8"});
  assert.notEqual(call("--cache","git","reset").status,0);
  const cached = () => call("--cache","git","status");
  assert.equal(cached().status,0);
  assert.match(cached().stderr,/cached Git snapshot/);
  assert.equal(call("clear-cache").status,0);
  assert.doesNotMatch(cached().stderr,/cached/);
  const stats = JSON.parse(call("stats").stdout);
  assert.equal(stats.runs,3);
  assert.equal(stats.hits,1);
  assert.equal(stats.inputBytes-stats.outputBytes,stats.savedBytes);
});
