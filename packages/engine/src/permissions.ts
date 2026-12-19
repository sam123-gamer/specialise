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
export const SENSITIVE = ["**/.env", "**/.env.*", "**/*.pem", "**/*.key", "**/id_rsa*", "**/.npmrc", "**/.netrc"];

export const DEFAULT_RULES: readonly Rule[] = [
  { effect: "allow", action: "read", pattern: "**" },
  ...SENSITIVE.map((pattern): Rule => ({ effect: "ask", action: "read", pattern })),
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

export const isSensitive = (path: string): boolean => SENSITIVE.some((p) => matchesPath(path, p));

function matchesPath(path: string, pattern: string): boolean {
  // Case is ignored because macOS file names usually ignore it, so `.ENV` is `.env`.
  return pattern === "**" || matchesGlob(path.toLowerCase(), pattern.toLowerCase());
}

function matches(rule: Rule, target: string): boolean {
  if (rule.action !== "shell") return matchesPath(target, rule.pattern);
  if (rule.pattern === "*" || rule.pattern === target) return true;
  // "git status*" must not allow "git status; rm -rf ~". Denying is safe to match loosely.
  if (rule.effect === "allow" && COMPOUND.test(target)) return false;
  const source = rule.pattern.split("*").map(RegExp.escape).join("[\\s\\S]*");
  return new RegExp(`^${source}$`).test(target);
}

/** Any matching deny wins. Otherwise the last matching rule does. No match means ask. */
export function decide(rules: readonly Rule[], action: Action, target: string): Effect {
  const hits = rules.filter((rule) => rule.action === action && matches(rule, target));
  if (hits.some((rule) => rule.effect === "deny")) return "deny";
  return hits.at(-1)?.effect ?? "ask";
}
