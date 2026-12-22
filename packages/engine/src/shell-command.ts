/** Reads a shell command well enough to judge what it really runs. It errs towards asking. */

export interface ShellReading {
  /** Every command found, at each stage of unwrapping, as `name args`. */
  parts: string[];
  /** Commands another program is told to run, which need allowing in their own right. */
  run: string[];
  /** Something is computed or hidden, so an allow rule isn't enough. */
  unsure: boolean;
}

const MAX_DEPTH = 5;
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!"]);
const KEYCHAIN = /library\/keychains|\.keychain\b/i;

/** Commands that run another one, and the options of theirs that take a value. */
const WRAPPERS: Record<string, readonly string[]> = {
  sudo: ["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-U"],
  doas: ["-u", "-C"],
  env: ["-u", "-C", "-P"],
  command: [],
  builtin: [],
  exec: ["-a"],
  nice: ["-n"],
  ionice: ["-c", "-n", "-p"],
  nohup: [],
  setsid: [],
  time: ["-o", "-f"],
  timeout: ["-s", "-k", "--signal", "--kill-after"],
  gtimeout: ["-s", "-k", "--signal", "--kill-after"],
  stdbuf: ["-i", "-o", "-e"],
  caffeinate: ["-t", "-w"],
  arch: ["-arch", "-e"],
  noglob: [],
  nocorrect: [],
  xargs: ["-a", "-d", "-E", "-I", "-J", "-L", "-n", "-P", "-R", "-S", "-s"],
  spc: [],
};

const base = (word: string) => word.replace(/^\\+/, "").replace(/^.*\//, "");

/** Splits a line into commands of words, removing quotes and redirections. */
function tokenize(command: string): string[][] {
  const commands: string[][] = [];
  let words: string[] = [];
  let word: string | null = null;
  let quote = "";
  let redirected = false;
  const endWord = () => {
    if (word === null) return;
    if (redirected) redirected = false;
    else if (word === "{" || word === "}") endCommand();
    else words.push(word);
    word = null;
  };
  const endCommand = () => {
    if (words.length > 0) commands.push(words);
    words = [];
  };
  for (let i = 0; i < command.length; i += 1) {
    const char = command.charAt(i);
    if (quote === "'") {
      if (char === "'") quote = "";
      else word += char;
    } else if (char === "\\") {
      const next = command.charAt(++i);
      if (next === "\n") continue;
      // Inside double quotes a backslash only escapes a few characters.
      word = (word ?? "") + (quote && !'"\\$`'.includes(next) ? `\\${next}` : next);
    } else if (quote) {
      if (char === '"') quote = "";
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      word ??= "";
    } else if (char === " " || char === "\t") {
      endWord();
    } else if (char === "<" || char === ">" || (char === "&" && command.charAt(i + 1) === ">")) {
      // A number just before is the stream being redirected, not an argument.
      if (word !== null && /^\d+$/.test(word)) word = null;
      endWord();
      while ("<>&|".includes(command.charAt(i + 1) || " ")) i += 1;
      redirected = true;
    } else if (";&|()`\n\r".includes(char)) {
      endWord();
      endCommand();
      redirected = false;
    } else {
      word = (word ?? "") + char;
    }
  }
  endWord();
  endCommand();
  return commands;
}

function readLine(line: string, depth: number, out: ShellReading): void {
  if (depth > MAX_DEPTH) {
    out.unsure = true;
    return;
  }
  if (/\$\(|`|[<>]\(/.test(line)) out.unsure = true;
  for (const words of tokenize(line)) readWords(words, depth, out);
}

function readWords(input: string[], depth: number, out: ShellReading): void {
  if (depth > MAX_DEPTH) {
    out.unsure = true;
    return;
  }
  let words = input;
  while (words[0] !== undefined && (KEYWORDS.has(words[0]) || /^[A-Za-z_]\w*\+?=/.test(words[0]))) words = words.slice(1);
  const [first, ...args] = words;
  if (first === undefined) return;
  const name = base(first);
  out.parts.push([name, ...args].join(" "));
  if (args.some((arg) => KEYCHAIN.test(arg))) out.unsure = true;
  // A command named by a variable could be anything.
  if (first.includes("$")) out.unsure = true;

  if (name === "security" || name === "eval") out.unsure = true;
  if (name === "eval") readLine(args.join(" "), depth + 1, out);
  else if ((name === "source" || name === ".") && (args[0] === undefined || args[0].includes("$"))) out.unsure = true;
  else if (SHELLS.has(name)) readShellArguments(args, depth, out);
  else if (name === "find") readFind(args, depth, out);
  else if (name === "git") readGit(args, depth, out);
  else if (Object.hasOwn(WRAPPERS, name)) {
    const takesValue = WRAPPERS[name] ?? [];
    let rest = args;
    while (rest[0]?.startsWith("-")) {
      const option = rest[0];
      // `env -S` splits one string into a whole command.
      if (name === "env" && /^(-S|--split-string)/.test(option)) {
        const value = option.replace(/^(-S|--split-string=?)/, "");
        readLine([value || rest[1] || "", ...rest.slice(value ? 1 : 2)].join(" "), depth + 1, out);
        return;
      }
      rest = rest.slice(takesValue.includes(option) ? 2 : 1);
    }
    if ((name === "timeout" || name === "gtimeout") && rest.length > 0) rest = rest.slice(1);
    // Wrappers don't count towards the depth: each one only shortens the command.
    readWords(rest, depth, out);
  }
}

function readShellArguments(args: string[], depth: number, out: ShellReading): void {
  let inline = false;
  let i = 0;
  for (; i < args.length && /^[-+]./.test(args[i] as string); i += 1) {
    const option = args[i] as string;
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(option)) inline = true;
    if (/^[-+][oO]$/.test(option)) i += 1;
  }
  const script = args[i];
  if (inline && script !== undefined) {
    if (/^\$/.test(script)) out.unsure = true;
    readLine(script, depth + 1, out);
  } else if (script === undefined || script === "-") {
    // With no script it runs whatever it is fed.
    out.unsure = true;
  }
}

function readFind(args: string[], depth: number, out: ShellReading): void {
  const test = args.findIndex((arg) => /^[-!(]/.test(arg));
  const folders = (test === -1 ? args : args.slice(0, test)).join(" ") || ".";
  const told = (words: string[]) => {
    const inner: ShellReading = { parts: [], run: [], unsure: false };
    readWords(words, depth + 1, inner);
    out.parts.push(...inner.parts);
    out.run.push(words.join(" "));
    out.unsure ||= inner.unsure;
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (arg === "-delete") told(["rm", folders]);
    if (!/^-(exec|execdir|ok|okdir)$/.test(arg)) continue;
    let end = i + 1;
    while (end < args.length && args[end] !== ";" && args[end] !== "+") end += 1;
    told(args.slice(i + 1, end));
    i = end;
  }
}

/** Settings given on the command line can make git run any program. */
function readGit(args: string[], depth: number, out: ShellReading): void {
  for (let i = 0; i < args.length && (args[i] as string).startsWith("-"); i += 1) {
    const option = args[i] as string;
    if (option.startsWith("--config-env")) out.unsure = true;
    if (option === "-C") i += 1;
    if (option !== "-c") continue;
    const setting = args[++i] ?? "";
    if (/^core\./i.test(setting)) out.unsure = true;
    const alias = /^alias\.[^=]*=\s*!([\s\S]*)$/i.exec(setting);
    if (alias) {
      out.unsure = true;
      readLine(alias[1] as string, depth + 1, out);
    }
  }
}

export function readShell(command: string): ShellReading {
  const out: ShellReading = { parts: [], run: [], unsure: KEYCHAIN.test(command) };
  readLine(command, 0, out);
  // Also split without regard to quotes, so text hidden in a substitution is still seen.
  for (const piece of command.split(/&&|\|\||[;&|`(){}\n\r]/)) {
    const words = piece.trim().split(/\s+/).filter((word) => word !== "");
    const ignored: ShellReading = { parts: [], run: [], unsure: false };
    readWords(words, MAX_DEPTH, ignored);
    out.parts.push(...ignored.parts);
  }
  return out;
}
