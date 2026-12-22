import { matchesGlob } from "node:path";

/**
 * `agent` starts a sub-agent, whose own actions are each checked too.
 * `connector` uses a tool from a connected service, with a target like `github/create_issue`.
 * `deploy` publishes a project. `dns` drafts DNS changes; only the user can apply them.
 */
export const ACTIONS = ["read", "edit", "shell", "agent", "connector", "deploy", "dns"] as const;
export type Action = (typeof ACTIONS)[number];
export type Effect = "allow" | "ask" | "deny";

export interface Rule {
  effect: Effect;
  action: Action;
  /** A path glob for read and edit. For shell, a command where `*` matches anything. */
  pattern: string;
}

/** Files that often hold secrets. Searches skip them and reading one needs approval. */
export const SENSITIVE = [
  "**/.env", "**/.env.*", "**/.envrc", "**/.dev.vars", "**/.dev.vars.*",
  "**/*.pem", "**/*.key", "**/*.p12", "**/*.pfx",
  "**/id_rsa*", "**/id_ed25519*", "**/id_ecdsa*", "**/id_dsa*",
  "**/.npmrc", "**/.netrc", "**/.pypirc", "**/.git-credentials",
  "**/.aws/credentials", "**/.docker/config.json",
  "**/*.tfstate", "**/*.tfstate.*", "**/credentials.json", "**/*service-account*.json",
];

/** Public halves of key pairs are safe to read and to publish. */
const PUBLIC_KEY = "**/id_*.pub";

export const DEFAULT_RULES: readonly Rule[] = [
  { effect: "allow", action: "read", pattern: "**" },
  ...SENSITIVE.map((pattern): Rule => ({ effect: "ask", action: "read", pattern })),
  { effect: "allow", action: "read", pattern: PUBLIC_KEY },
  { effect: "ask", action: "edit", pattern: "**" },
  { effect: "deny", action: "edit", pattern: "**/.git/**" },
  { effect: "ask", action: "shell", pattern: "*" },
  { effect: "allow", action: "agent", pattern: "**" },
  { effect: "ask", action: "connector", pattern: "**" },
  { effect: "ask", action: "deploy", pattern: "**" },
  { effect: "allow", action: "dns", pattern: "**" },
];

/** Characters that let one command carry another: chaining, substitution, redirection. */
const COMPOUND = /[;&|`$<>(){}\n\r\\]/;

export const isSensitive = (path: string): boolean =>
  !matchesPath(path, PUBLIC_KEY) && SENSITIVE.some((p) => matchesPath(path, p));

/** Commands that run another one, and the options of theirs that take a value. */
const WRAPPERS: Record<string, readonly string[]> = {
  sudo: ["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-T", "-U"],
  env: ["-u", "-C", "-S"],
  command: [],
  exec: ["-a"],
  nice: ["-n"],
};

/** The commands inside one line, each reduced to what actually runs: no wrappers, variables or path. */
export function shellParts(command: string): string[] {
  const base = (word: string) => word.replace(/^\\+/, "").replace(/^.*\//, "");
  return command.split(/&&|\|\||[;&|`(){}\n\r]/).map((part) => {
    let words = part.trim().split(/\s+/).filter((word) => word !== "");
    for (;;) {
      const first = words[0];
      if (first === undefined) break;
      const wrapper = base(first);
      if (/^[A-Za-z_]\w*=/.test(first)) words = words.slice(1);
      else if (Object.hasOwn(WRAPPERS, wrapper)) {
        const takesValue = WRAPPERS[wrapper] ?? [];
        words = words.slice(1);
        while (words[0]?.startsWith("-")) words = words.slice(takesValue.includes(words[0]) ? 2 : 1);
      } else break;
    }
    const [first = "", ...rest] = words;
    return [base(first), ...rest].join(" ");
  }).filter((part) => part !== "");
}

function matchesPath(path: string, pattern: string): boolean {
  // Case is ignored because macOS file names usually ignore it, so `.ENV` is `.env`.
  if (pattern === "**") return true;
  const [lower, glob] = [path.toLowerCase(), pattern.toLowerCase()];
  if (matchesGlob(lower, glob)) return true;
  // `**` doesn't step into folders that start with a dot, such as .ssh, so try each tail of the path.
  if (!glob.startsWith("**/")) return false;
  const parts = lower.split("/");
  return parts.slice(1).some((_, i) => matchesGlob(parts.slice(i + 1).join("/"), glob.slice(3)));
}

function matches(rule: Rule, target: string): boolean {
  if (rule.action !== "shell") return matchesPath(target, rule.pattern);
  if (rule.pattern === "*" || rule.pattern === target) return true;
  // "git status*" must not allow "git status; rm -rf ~". Denying is safe to match loosely.
  if (rule.effect === "allow" && COMPOUND.test(target)) return false;
  const source = rule.pattern.split("*").map(RegExp.escape).join("[\\s\\S]*");
  const pattern = new RegExp(`^${source}$`);
  if (pattern.test(target)) return true;
  return rule.effect === "deny" && shellParts(target).some((part) => pattern.test(part));
}

/** Any matching deny wins. Otherwise the last matching rule does. No match means ask. */
export function decide(rules: readonly Rule[], action: Action, target: string): Effect {
  const hits = rules.filter((rule) => rule.action === action && matches(rule, target));
  if (hits.some((rule) => rule.effect === "deny")) return "deny";
  return hits.at(-1)?.effect ?? "ask";
}
