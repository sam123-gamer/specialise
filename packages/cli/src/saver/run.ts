/** Runs a command and shortens what it prints, so agents read fewer tokens. Owned by the token saver. */
import { spawn } from "node:child_process";
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { recordOptimization } from "@specialise/engine";
import { classify, filter } from "./filters.ts";

const cacheDir = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "specialise", "snapshots");

export function sweep(all = false) {
  mkdirSync(cacheDir,{recursive:true,mode:0o700});
  for (const name of readdirSync(cacheDir)) {
    if (/^\d+-[a-f0-9]{64}$/.test(name) && (all || Number(name.split("-")[0]) <= Date.now())) {
      try { unlinkSync(join(cacheDir,name)); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    }
  }
}

function cacheKey(args: string[]) {
  const context = Object.entries(process.env).filter(([key]) => /^(GIT_|LANG|LC_|PATH|HOME)/.test(key)).sort();
  return createHash("sha256").update(JSON.stringify([process.cwd(),args,context])).digest("hex");
}

/** Holds a stream so it can be filtered whole. Past the limit it is passed through unchanged. */
function capture(from: NodeJS.ReadableStream | null, to: NodeJS.WriteStream) {
  let held: Buffer[] | undefined = [], size = 0;
  const flush = () => {
    for (const chunk of held ?? []) to.write(chunk);
    held = undefined;
  };
  from?.on("data", (chunk: Buffer) => {
    if (!held) { to.write(chunk); return; }
    held.push(chunk);
    size += chunk.length;
    if (size > 16_000_000) flush();
  });
  return { to, flush, take: () => (held ? Buffer.concat(held) : undefined) };
}

export async function run(command: string, args: string[], raw: boolean, cache = false) {
  const { kind, label } = classify(command,args);
  const record = (bytes: number, output: string, hit: boolean) => {
    try { recordOptimization(kind,bytes,output,hit,label); } catch { console.error("spc: statistics unavailable"); }
  };
  if (cache) {
    if (command !== "git" || ![["status"],["status","--short"],["diff","--stat"]].some(spec => JSON.stringify(spec) === JSON.stringify(args)))
      throw new Error("Only git status, git status --short and git diff --stat support --cache. No command was run.");
    sweep();
    const key = cacheKey(args);
    const snapshot = readdirSync(cacheDir).find(name => /^\d+-[a-f0-9]{64}$/.test(name) && name.endsWith("-"+key) && Number(name.split("-")[0]) > Date.now());
    if (snapshot) {
      try {
        const entry = JSON.parse(readFileSync(join(cacheDir,snapshot),"utf8"));
        if (typeof entry.output === "string" && Number.isSafeInteger(entry.bytes)) {
          console.error("spc: cached Git snapshot (up to 10s old)");
          process.stdout.write(entry.output);
          return record(entry.bytes,entry.output,true);
        }
      } catch { /* Another process may have removed an expired snapshot. */ }
    }
  }
  // Build tools and installers report progress on stderr; other commands keep stderr untouched.
  const noisy = kind === "tests" || kind === "build" || kind === "install";
  const child = spawn(command, args, { stdio: ["inherit", raw ? "inherit" : "pipe", !raw && noisy ? "pipe" : "inherit"] });
  const closed = new Promise<[number | null, NodeJS.Signals | null]>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve([code, signal]));
  });
  process.stdout.on("error", (e: NodeJS.ErrnoException) => { if (e.code !== "EPIPE") throw e; });
  const streams = [capture(child.stdout, process.stdout), capture(child.stderr, process.stderr)];
  // If we are stopped part-way, print what arrived so nothing is lost.
  const stop = (signal: NodeJS.Signals) => {
    for (const stream of streams) stream.flush();
    child.kill(signal);
  };
  process.once("SIGINT", stop).once("SIGTERM", stop);
  let code: number | null, signal: NodeJS.Signals | null;
  try { [code, signal] = await closed; }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    console.error("spc: command not found: " + command);
    process.exitCode = 127;
    return;
  } finally { process.off("SIGINT", stop).off("SIGTERM", stop); }
  process.exitCode = code ?? (signal === "SIGINT" ? 130 : 1);
  let output = "", bytes = 0, shown = "";
  for (const stream of streams) {
    const data = stream.take();
    if (!data?.length) continue;
    // Binary output goes through byte for byte.
    const text = isUtf8(data) && !data.includes(0) ? data.toString("utf8") : undefined;
    const short = text === undefined ? undefined : filter(command,args,text,code === 0);
    stream.to.write(short === undefined || short === text ? data : short);
    if (short === undefined) continue; // Binary isn't counted.
    bytes += data.length;
    shown += short;
    if (stream.to === process.stdout) output = short;
  }
  if (!raw) record(bytes,shown,false);
  if (code === 0 && cache) {
    try { writeFileSync(join(cacheDir,(Date.now()+10000)+"-"+cacheKey(args)),JSON.stringify({output,bytes}),{mode:0o600,flag:"wx"}); }
    catch { console.error("spc: snapshot not saved"); }
  }
}

