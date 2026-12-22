/** Rewrites an agent's shell command so that the commands the saver knows run through `spc`. */
import { classify } from "./filters.ts";

type Segment = { start: number; words: string[]; pipedOn: boolean };

/** Splits a command into simple commands. Returns undefined for anything it can't read safely. */
function parse(command: string): Segment[] | undefined {
  if (/`|\$\(|<<|\\\n/.test(command)) return;
  const segments: Segment[] = [];
  let segment: Segment = { start: -1, words: [], pipedOn: false };
  let word = "", quote = "";
  const endWord = () => { if (word) segment.words.push(word); word = ""; };
  const endSegment = (pipedOn: boolean) => {
    endWord();
    if (segment.words.length) segments.push({ ...segment, pipedOn });
    segment = { start: -1, words: [], pipedOn: false };
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote) {
      if (c === "\\" && quote === '"') word += c + (command[++i] ?? "");
      else { word += c; if (c === quote) quote = ""; }
      continue;
    }
    if (c === " " || c === "\t") { endWord(); continue; }
    if (c === ";" || c === "\n") { endSegment(false); continue; }
    if (c === "|") {
      if (command[i + 1] === "&") return;
      const or = command[i + 1] === "|";
      endSegment(!or);
      if (or) i++;
      continue;
    }
    if (c === "&") {
      if (command[i + 1] !== "&") return;
      endSegment(false);
      i++;
      continue;
    }
    // Only throwing stderr away or merging it is safe; every other redirect leaves the command alone.
    const redirect = !word && /^2>(&1|\/dev\/null)(?=$|[\s;&|])/.exec(command.slice(i));
    if (redirect) { i += redirect[0].length - 1; continue; }
    if ("<>()".includes(c) || (c === "#" && !word)) return;
    if (segment.start < 0) segment.start = i;
    if (c === '"' || c === "'") quote = c;
    if (c === "\\") word += c + (command[++i] ?? "");
    else word += c;
  }
  if (quote) return;
  endSegment(false);
  return segments;
}

const keywords = new Set(["if", "then", "else", "elif", "fi", "for", "while", "until", "do", "done", "case", "esac", "select", "function", "coproc", "!", "{", "}", "[[", "time", "exec", "eval", "sudo", "doas"]);

export function rewrite(command: string): string {
  const segments = parse(command);
  if (!segments || segments.some(s => keywords.has(s.words[0]!) || s.words.includes("sudo"))) return command;
  let out = command;
  for (const { start, words, pipedOn } of [...segments].reverse()) {
    const [name = "", ...args] = words;
    // A quoted or assigned first word (FOO=1 npm test) is not a plain program name.
    if (pipedOn || /["'\\=$]/.test(name) || name === "spc" || name === "rtk") continue;
    if (classify(name, args).kind === "other") continue;
    if (args.some(a => /^(--watch(All)?|--interactive)(=|$)|^-(exec|execdir|ok|okdir|delete)$/.test(a)) || (/tsc|vitest/.test(words.join(" ")) && args.includes("-w"))) continue;
    out = out.slice(0, start) + "spc " + out.slice(start);
  }
  return out;
}

/** The reply for Claude Code's PreToolUse hook, or "" to leave the tool call alone. */
export function reply(input: string): string {
  let data: unknown;
  try { data = JSON.parse(input); } catch { return ""; }
  if (typeof data !== "object" || data === null || !("tool_name" in data) || data.tool_name !== "Bash" || !("tool_input" in data)) return "";
  const tool = data.tool_input;
  if (typeof tool !== "object" || tool === null || !("command" in tool) || typeof tool.command !== "string") return "";
  const command = rewrite(tool.command);
  if (command === tool.command) return "";
  return JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecisionReason: "SPECIALISE token saver", updatedInput: { ...tool, command } } });
}

/** Never fails and never blocks: any problem means the command runs as written. */
export async function hook(agent: string): Promise<void> {
  try {
    if (agent !== "claude") return;
    let input = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) {
      input += chunk;
      if (input.length > 2_000_000) return;
    }
    const out = reply(input);
    if (out) process.stdout.write(out + "\n");
  } catch { /* A hook must not get in the way. */ }
}
