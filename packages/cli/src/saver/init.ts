/** Adds the hook to Claude Code's settings, after showing the change and asking. */
import { copyFileSync, constants, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";

const command = "spc hook claude";
const entry = { matcher: "Bash", hooks: [{ type: "command", command }] };

export const snippet = `## Token saver
Prefix noisy shell commands with \`spc\` (git status/diff/log, ls, find, grep, rg, cat, tests, builds,
installs, docker ps), for example \`spc npm test\`. Output is shortened; errors and exit status are kept.
Use \`spc --raw <command>\` when you need the full output.`;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

async function prompt(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) { console.log(question + " no (not an interactive terminal)"); return false; }
  const io = createInterface({ input: process.stdin, output: process.stdout });
  try { return /^y(es)?$/i.test((await io.question(question + " [y/N] ")).trim()); }
  finally { io.close(); }
}

const hookCommands = (group: unknown): string[] =>
  isObject(group) && Array.isArray(group.hooks) ? group.hooks.flatMap(h => (isObject(h) && typeof h.command === "string" ? [h.command] : [])) : [];
const isRtk = (c: string) => /\brtk(\.exe)?["']?\s+hook\b|rtk-rewrite/.test(c);

export async function init(options: { yes: boolean }, ask = prompt): Promise<void> {
  const file = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json");
  const before = existsSync(file) ? readFileSync(file, "utf8") : undefined;
  let settings: unknown;
  try { settings = before?.trim() ? JSON.parse(before) : {}; }
  catch { throw new Error(file + " is not valid JSON, so it was not changed."); }
  if (!isObject(settings)) throw new Error(file + " is not a JSON object, so it was not changed.");
  const hooks = settings.hooks ?? {};
  if (!isObject(hooks)) throw new Error('"hooks" in ' + file + " is not an object, so it was not changed.");
  const list = hooks.PreToolUse ?? [];
  if (!Array.isArray(list)) throw new Error('"hooks.PreToolUse" in ' + file + " is not a list, so it was not changed.");
  const done = () => console.log("\nFor Codex, OpenCode or Gemini, add this to a project's AGENTS.md (or GEMINI.md):\n\n" + snippet);

  if (list.some(g => hookCommands(g).includes(command))) {
    console.log("The Claude Code hook is already set up in " + file);
    return done();
  }
  let next: unknown[] = list;
  const rtk = list.flatMap(hookCommands).filter(isRtk);
  if (rtk.length) {
    console.log(`rtk already rewrites Claude Code's commands (${rtk.join(", ")}). Two rewriters would stack, so only one should run.`);
    if (options.yes || !(await ask("Replace rtk's hook with spc's?"))) {
      console.log("Kept rtk. spc's hook was not added and nothing was changed. To swap, run `spc init` in a terminal and answer y.");
      return done();
    }
    next = list.flatMap(group => {
      if (!isObject(group) || !Array.isArray(group.hooks) || !hookCommands(group).some(isRtk)) return [group];
      const rest = group.hooks.filter(h => !(isObject(h) && typeof h.command === "string" && isRtk(h.command)));
      return rest.length ? [{ ...group, hooks: rest }] : [];
    });
  }
  console.log(`Change to ${file}\n${rtk.map(c => `  remove PreToolUse hook: ${c}\n`).join("")}  add to hooks.PreToolUse:\n${JSON.stringify(entry, null, 2)}`);
  if (!(process.env.PATH ?? "").split(delimiter).some(dir => dir && existsSync(join(dir, "spc"))))
    console.log("Warning: `spc` is not on your PATH. Commands would fail after this change until it is.");
  // Replacing rtk was itself the consent.
  if (!rtk.length && !options.yes && !(await ask("Make this change?"))) {
    console.log("Nothing was changed.");
    return done();
  }
  settings.hooks = { ...hooks, PreToolUse: [...next, entry] };
  const text = JSON.stringify(settings, null, 2) + (before === undefined || before.endsWith("\n") ? "\n" : "");
  let target = file, mode = 0o600;
  if (before === undefined) mkdirSync(dirname(file), { recursive: true });
  else {
    target = realpathSync(file);
    mode = statSync(target).mode & 0o777;
    const backup = `${file}.spc-backup-${Date.now()}`;
    copyFileSync(target, backup, constants.COPYFILE_EXCL);
    console.log("Backup: " + backup);
  }
  const temp = target + ".spc-tmp-" + process.pid;
  writeFileSync(temp, text, { mode, flag: "wx" });
  renameSync(temp, target);
  console.log("Done. Restart Claude Code to use it.");
  done();
}
