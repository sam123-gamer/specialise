import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { configureSharing, forget, recall, remember, sharing, withMemory } from "@specialise/engine";

const path = join(import.meta.dirname,"../src/spc.ts");
const spc = (...args: string[]) => spawnSync(process.execPath, [path,...args], {encoding:"utf8"});

test("spc bounds stdout, preserves stderr, exit status and raw mode", () => {
  const run = spc(process.execPath,"-e","console.log('hello\\n'.repeat(4));console.error('warning');process.exitCode=4");
  assert.equal(run.status,4);
  assert.match(run.stdout,/hello  ×4/);
  assert.equal(run.stderr.trim(),"warning");
  const args = [process.execPath,"-e","process.stdout.write('A'.repeat(9000)+'tail')"];
  const compact = spc(...args).stdout;
  assert.match(compact,/1004 characters omitted/);
  assert.ok(compact.endsWith("tail"));
  assert.equal(spc("--raw",...args).stdout.length,9004);
});

test("CLI and agent share project and device notes with revocable prompt matching", t => {
  const dir = mkdtempSync(join(tmpdir(),"spc-memory-"));
  const before = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = dir;
  t.after(() => {
    if (before === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = before;
    rmSync(dir,{force:true,recursive:true});
  });
  const folder = process.cwd();
  assert.equal(sharing(), null);
  assert.equal(spc("remember","Examples use green tea").status,0);
  const id = remember("", "Green tea across projects");
  remember("/other","Private green tea");
  assert.equal(recall(folder).length,2);
  assert.equal(recall("/elsewhere").length,1);
  assert.equal(withMemory("codex",folder,"green"),"green");
  configureSharing(["codex"]);
  assert.equal(withMemory("engine",folder,"green"),"green");
  const prompt = withMemory("codex",folder,"green");
  assert.match(prompt,/Examples/);
  assert.match(prompt,/across projects/);
  assert.doesNotMatch(prompt,/Private/);
  assert.equal(withMemory("codex",folder,"orange"),"orange");
  configureSharing([]);
  assert.equal(withMemory("codex",folder,"green"),"green");
  assert.equal(spc("forget",String(id)).status,0);
  assert.equal(forget(id),false);
  assert.match(spc("recall","examples").stdout,/Examples/);
  assert.throws(() => remember(folder," "));
  assert.throws(() => remember(folder,"a".repeat(2001)));
});
