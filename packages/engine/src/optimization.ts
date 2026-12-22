import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { stripVTControlCharacters } from "node:util";

type Row = { kind: string; runs: number; hits: number; inputBytes: number; outputBytes: number };

function local<T>(f: (db: DatabaseSync) => T): T {
  const base = join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "specialise", "optimizer");
  mkdirSync(base, {recursive:true, mode:0o700});
  const db = new DatabaseSync(join(base,"metrics.db"));
  try {
    db.exec("PRAGMA busy_timeout=2000; CREATE TABLE IF NOT EXISTS totals(kind TEXT PRIMARY KEY, runs INTEGER, hits INTEGER, inputBytes INTEGER, outputBytes INTEGER); CREATE TABLE IF NOT EXISTS runs(at INTEGER, label TEXT, kind TEXT, inputBytes INTEGER, outputBytes INTEGER)");
    return f(db);
  } finally { db.close(); }
}

export function optimizationStats() {
  const byKind = local(db => db.prepare("SELECT * FROM totals ORDER BY inputBytes DESC").all() as Row[]);
  const sum = (key: Exclude<keyof Row, "kind">) => byKind.reduce((n,row) => n + row[key],0);
  const inputBytes = sum("inputBytes"), outputBytes = sum("outputBytes");
  const savedBytes = Math.max(0,inputBytes-outputBytes);
  return { runs: sum("runs"), hits: sum("hits"), inputBytes, outputBytes, savedBytes,
    estimatedTokensSaved: Math.floor(savedBytes/4), byKind };
}

const keepDays = 90;

/** `label` names the program and subcommand only; never pass arguments, which can hold secrets. */
export function recordOptimization(kind: string, inputBytes: number, output: string, hit: boolean, label = kind, now = Date.now()) {
  local(db => {
    const outputBytes = Buffer.byteLength(output);
    db.prepare("INSERT INTO totals VALUES (?,1,?,?,?) ON CONFLICT(kind) DO UPDATE SET runs=runs+1,hits=hits+excluded.hits,inputBytes=inputBytes+excluded.inputBytes,outputBytes=outputBytes+excluded.outputBytes")
      .run(kind,Number(hit),inputBytes,outputBytes);
    db.prepare("INSERT INTO runs VALUES (?,?,?,?,?)").run(now,label,kind,inputBytes,outputBytes);
    db.prepare("DELETE FROM runs WHERE at < ?").run(now - keepDays * 86_400_000);
  });
}

export type CommandUsage = { name: string; runs: number; inputBytes: number; outputBytes: number };

/** The busiest commands by bytes saved, and each of the last 7 days (UTC). */
export function optimizationHistory(now = Date.now()) {
  return local(db => {
    const sums = "COUNT(*) AS runs, SUM(inputBytes) AS inputBytes, SUM(outputBytes) AS outputBytes FROM runs";
    return {
      top: db.prepare(`SELECT label AS name, ${sums} GROUP BY label ORDER BY SUM(inputBytes)-SUM(outputBytes) DESC, runs DESC LIMIT 5`).all() as CommandUsage[],
      days: db.prepare(`SELECT date(at/1000,'unixepoch') AS name, ${sums} WHERE at >= ? GROUP BY name ORDER BY name`).all(Math.floor(now / 86_400_000 - 6) * 86_400_000) as CommandUsage[],
    };
  });
}

export function commandKind(name: string, args: string[]) {
  if (name === "git" && args[0] === "status") return "git status";
  if (name === "git" && args[0] === "diff") return "git diff";
  if (["vitest","jest","pytest"].includes(name) || (["npm","pnpm","yarn","bun","cargo","go"].includes(name) && args.includes("test")) ||
      (name === "node" && args.includes("--test"))) return "tests";
  return "other";
}

export function compact(kind: string, text: string) {
  const clean = stripVTControlCharacters(text);
  let passed = 0;
  let result = clean.split("\n").filter(line => {
    if (kind === "git status") return !/^\s*\(use "git /.test(line);
    if (kind === "tests" && /^(?:✔ |✓ |PASS |ok \d+ - )/.test(line) && !/fail|error|skip|todo/i.test(line)) {
      passed++;
      return false;
    }
    return true;
  }).join("\n");
  if (passed) result = passed + " passing lines folded\n" + result;
  if (kind === "git diff") {
    result = result.replace(/^diff --git a\/(.+) b\/\1\nindex [a-f0-9]+\.\.[a-f0-9]+ \d+\n--- a\/\1\n\+\+\+ b\/\1\n/gm,"diff $1\n");
  } else {
    result = result.replace(/^([^\n]+)\n(?:\1\n){2,}/gm, group => {
      const lines = group.split("\n");
      const shorter = lines[0] + "  ×" + (lines.length - 1) + "\n";
      return Buffer.byteLength(shorter) <= Buffer.byteLength(group) ? shorter : group;
    });
  }
  return Buffer.byteLength(result) > Buffer.byteLength(clean) ? clean : result;
}
