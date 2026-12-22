/** What the saver knows about each command, and how to shorten its output. When unsure, a filter returns the original. */
import { stripVTControlCharacters } from "node:util";
import { basename } from "node:path";
import { compact } from "@specialise/engine";

export type Kind = "git status" | "git diff" | "git log" | "ls" | "find" | "grep" | "cat" | "docker" | "tests" | "build" | "install" | "other";
export type Command = { kind: Kind; label: string };

/** Options that take a value, skipped when looking for a subcommand. */
const valued: Record<string, string[]> = {
  git: ["-C", "-c", "--git-dir", "--work-tree"],
  npm: ["-w", "--workspace", "--prefix"], pnpm: ["-F", "--filter", "-C", "--dir"], yarn: ["--cwd"],
};

function words(name: string, args: string[]) {
  let i = 0;
  while (i < args.length && args[i]!.startsWith("-")) i += valued[name]?.includes(args[i]!) ? 2 : 1;
  return args.slice(i);
}

/** `label` holds only the program and a known subcommand, never other arguments, so it is safe to store. */
export function classify(command: string, args: string[]): Command {
  const name = basename(command);
  const [sub = "", next = ""] = words(name, args);
  const as = (kind: Kind, label = name): Command => ({ kind, label });
  const tool = (t: string, rest: string[], prefix: string): Command | undefined => {
    if (["vitest", "jest", "pytest"].includes(t)) return as("tests", prefix + t);
    if (t === "tsc") return as("build", prefix + t);
    if ((t === "vite" || t === "next") && rest.includes("build")) return as("build", prefix + t + " build");
  };
  if (name === "git") {
    if (sub === "status" || sub === "diff" || sub === "log") return as(`git ${sub}`, `git ${sub}`);
    return as("other");
  }
  if (name === "ls" || name === "tree") return as("ls");
  if (name === "find") return as("find");
  if (name === "grep" || name === "rg") return as("grep");
  if (name === "cat") return as("cat");
  if (name === "docker" && (sub === "ps" || sub === "images")) return as("docker", `docker ${sub}`);
  if (["npm", "pnpm", "yarn", "bun"].includes(name)) {
    if (["install", "i", "ci", "add"].includes(sub)) return as("install", `${name} ${sub}`);
    if (sub === "test" || sub === "t") return as("tests", `${name} test`);
    if (sub === "run" && (next === "test" || next === "build")) return as(next === "test" ? "tests" : "build", `${name} run ${next}`);
    return as("other");
  }
  if (name === "npx" || name === "bunx") return tool(sub, args, name + " ") ?? as("other");
  if (name === "cargo") {
    if (sub === "test") return as("tests", "cargo test");
    if (["build", "check", "clippy"].includes(sub)) return as("build", `cargo ${sub}`);
  }
  if (name === "go") {
    if (sub === "test") return as("tests", "go test");
    if (sub === "build" || sub === "vet") return as("build", `go ${sub}`);
  }
  if (name === "node" && args.includes("--test")) return as("tests", "node --test");
  return tool(name, args, "") ?? as("other");
}

const important = /\b(errors?|fail(s|ed|ure|ures)?|fatal|exception|panic(ked)?|traceback|warn(ing)?s?)\b|✖|✗|[\w/-]+\.[A-Za-z]\w*[:(]\d+/i;
const lines = (text: string) => {
  const all = text.split("\n");
  if (all.at(-1) === "") all.pop();
  return all;
};
const join = (all: string[]) => all.join("\n") + "\n";

/** Unknown commands: collapse repeats, then keep both ends of huge output and every line that looks like a problem. */
function generic(text: string, ok: boolean) {
  const out = compact("other", text);
  if (!ok || out.length <= 8000) return out;
  const kept = out.slice(4000, -4000).split("\n").filter(line => important.test(line)).join("\n");
  return out.slice(0, 4000) + "\n… " + (out.length - 8000) + " characters omitted · spc --raw for all …\n" + (kept && kept + "\n…\n") + out.slice(-4000);
}

function gitLog(text: string) {
  const out: string[] = [];
  const all = lines(text);
  let i = 0;
  while (i < all.length) {
    const head = /^commit ([0-9a-f]{40,64})( \(.+\))?$/.exec(all[i++]!);
    if (!head) return text;
    if (all[i]?.startsWith("Merge: ")) i++;
    const author = /^Author: +(.*?)(?: <.*>)?$/.exec(all[i++] ?? "");
    const date = /^Date: +\w{3} (\w{3} \d+) [\d:]+ (\d{4}) [+-]\d{4}$/.exec(all[i++] ?? "");
    if (!author || !date || all[i++] !== "") return text;
    const body: string[] = [];
    while (i < all.length && !all[i]!.startsWith("commit ")) {
      const line = all[i++]!;
      // Anything that isn't an indented message line means -p, --stat or similar.
      if (line !== "" && !line.startsWith("    ")) return text;
      if (line.trim()) body.push(line.trim());
    }
    const extra = body.length > 1 ? ` (+${body.length - 1} body lines)` : "";
    out.push(`${head[1]!.slice(0, 8)}${head[2] ?? ""} ${date[1]} ${date[2]} ${author[1]}: ${body[0] ?? ""}${extra}`);
  }
  return join(out);
}

function capList(all: string[], head: number, tail: number) {
  if (all.length <= head + tail + 5) return all;
  const middle = all.slice(head, all.length - tail);
  return [...all.slice(0, head), `… ${middle.length} more lines of ${all.length} · spc --raw for all …`, ...middle.filter(l => important.test(l)), ...all.slice(all.length - tail)];
}

function ls(text: string, name: string) {
  if (name === "tree") {
    const out = capList(lines(text), 150, 10);
    return join(out);
  }
  // `ls -R` and `ls a b` print one block per folder; cap each block on its own.
  return join(text.replace(/\n$/, "").split("\n\n").map(block => capList(block.split("\n"), 50, 10).join("\n")).join("\n\n").split("\n"));
}

function find(text: string, args: string[]) {
  const all = lines(text);
  if (all.length <= 30 || args.some(a => /^-(exec|execdir|ok|okdir|ls|printf|print0|fprint)/.test(a)) || all.some(l => !l || /^\s|\t/.test(l))) return text;
  const folders = new Map<string, string[]>();
  for (const path of all) {
    const cut = path.lastIndexOf("/");
    const folder = cut < 0 ? "./" : path.slice(0, cut + 1);
    const names = folders.get(folder) ?? [];
    names.push(path.slice(cut + 1));
    folders.set(folder, names);
  }
  const out = [`${all.length} paths in ${folders.size} folders`];
  for (const [folder, names] of folders)
    out.push(`${folder} (${names.length}): ${names.slice(0, 20).join("  ")}${names.length > 20 ? `  … +${names.length - 20} more` : ""}`);
  return join(out);
}

function grep(text: string) {
  const files = new Map<string, { line: string; text: string }[]>();
  const all = lines(text);
  for (const row of all) {
    const match = /^([^:\n]+):(\d+):(.*)$/.exec(row);
    if (!match || /^\d+$/.test(match[1]!)) return text;
    const found = files.get(match[1]!) ?? [];
    found.push({ line: match[2]!, text: match[3]!.trim() });
    files.set(match[1]!, found);
  }
  const out = [`${all.length} matches in ${files.size} files`];
  for (const [file, found] of files) {
    out.push(`${file} (${found.length})`);
    let shown = 0;
    const rest: string[] = [];
    for (const hit of found) {
      if (shown < 8 || important.test(hit.text)) {
        shown++;
        out.push(`  ${hit.line}: ${hit.text.length > 160 && !important.test(hit.text) ? hit.text.slice(0, 160) + "…" : hit.text}`);
      } else rest.push(hit.line);
    }
    if (rest.length) out.push(`  … +${rest.length} more at lines ${rest.join(",")}`);
  }
  return join(out);
}

function cat(text: string) {
  const all = lines(text);
  if (all.length <= 400) return text;
  const middle = all.slice(150, -50);
  const kept = middle.flatMap((line, i) => (important.test(line) ? [`${151 + i}: ${line}`] : []));
  return join([...all.slice(0, 150), `… lines 151-${all.length - 50} of ${all.length} omitted · spc --raw for all${kept.length ? "; possible problems among them:" : ""} …`, ...kept, ...all.slice(-50)]);
}

function docker(text: string) {
  const all = lines(text);
  const header = all[0] ?? "";
  if (!/^(CONTAINER ID|REPOSITORY|IMAGE) /.test(header)) return text;
  const starts = [...header.matchAll(/\S+(?: \S+)*/g)].map(m => m.index);
  return join(all.map(row => starts.map((start, i) => row.slice(start, starts[i + 1]).trim() || "-").join(" | ")));
}

const installNoise = /^\s*$|looking for funding|run `npm fund`|^To address .*, run:|^\s*npm audit( fix.*)?$|^Run `npm audit`|^Progress: resolved|^\[\d+\/\d+\] |^npm (http|timing|sill|verb) |^[⠁-⣿]|^➤ YN0013|^\s*Downloading |^[+-]{5,}$/;
const buildNoise = /^\s*(Compiling|Checking|Downloading|Downloaded|Updating|Locking|Adding|Blocking|Fetching) |^go: downloading |^\s*(transforming|rendering chunks|computing gzip size)|^\s*✓ \d+ modules transformed|^\s*(Creating an optimized production build|Collecting page data|Collecting build traces|Finalizing page optimization|Generating static pages)|^\s*$/;
/** Lines that only say something passed. Failures, their details and summaries never match. */
const passing = [
  /^\s*(✔|✓|√) (?!.*(fail|error|skip|todo|warn))/i, /^PASS (?!.*(fail|error))/, /^\s*ok \d+ - (?!.*#\s*(skip|todo))/i,
  /^test \S.* \.\.\. ok$/, /^=== (RUN|PAUSE|CONT)\s/, /^\s*--- PASS: /, /^\S+\.py \.+\s+\[\s*\d+%\]$/, /^\S+::\S+ PASSED\s+\[\s*\d+%\]$/,
];

function drop(text: string, noise: RegExp) {
  // A carriage return overwrites the line, so only the last part was ever visible.
  return join(lines(text).map(l => l.replace(/\r$/, "").split("\r").at(-1)!).filter(l => !noise.test(l)));
}

function tests(text: string) {
  const all = lines(text);
  const kept = all.filter(line => !passing.some(p => p.test(line)));
  const folded = all.length - kept.length;
  return folded ? join([`${folded} passing lines folded`, ...kept]) : text;
}

const LOCKFILE = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Gemfile\.lock|composer\.lock|go\.sum)$/;
const DIFF_KEEP = 40_000;

/**
 * Lockfile changes are folded to a count, and a very long diff keeps its start and every file name.
 * The change itself is never rewritten: what's kept is exactly what git printed.
 */
export function gitDiff(text: string): string {
  const files = text.split(/^(?=diff(?: --git)? )/m);
  const folded = files.map((part) => {
    const name = /^diff(?: --git a\/\S+ b\/| )(\S+)/.exec(part)?.[1];
    if (!name || !LOCKFILE.test(name)) return part;
    const changed = part.split("\n").filter((line) => /^[+-](?![+-]{2} )/.test(line)).length;
    return `diff ${name}\n(lockfile: ${changed} changed lines folded; spc --raw git diff -- ${name} shows them)\n`;
  }).join("");
  if (folded.length <= DIFF_KEEP) return folded;
  const names = files.flatMap((part) => /^diff(?: --git a\/\S+ b\/| )(\S+)/.exec(part)?.[1] ?? []);
  const head = folded.slice(0, DIFF_KEEP);
  const cut = head.lastIndexOf("\n");
  return `${head.slice(0, cut)}\n… ${folded.length - cut} more characters of the diff omitted. Files changed (${names.length}): ${names.join(", ")}\nspc --raw git diff shows everything, or git diff -- <file> for one file.\n`;
}

/** `ok` is false when the command failed: then nothing is capped, only known noise is removed. */
export function filter(command: string, args: string[], text: string, ok: boolean): string {
  const clean = stripVTControlCharacters(text);
  const { kind } = classify(command, args);
  const capped = (): string => {
    switch (kind) {
      case "tests": return tests(clean);
      case "build": return drop(clean, buildNoise);
      case "install": return drop(clean, installNoise);
      case "git status": return compact(kind, clean);
      case "git diff": return ok ? gitDiff(compact(kind, clean)) : clean;
      case "other": return generic(clean, ok);
      default:
        if (!ok) return clean;
        if (kind === "git log") return gitLog(clean);
        if (kind === "ls") return ls(clean, basename(command));
        if (kind === "find") return find(clean, args);
        if (kind === "grep") return grep(clean);
        if (kind === "cat") return cat(clean);
        return docker(clean);
    }
  };
  if (!clean) return clean;
  const result = capped();
  return Buffer.byteLength(result) < Buffer.byteLength(clean) ? result : clean;
}
