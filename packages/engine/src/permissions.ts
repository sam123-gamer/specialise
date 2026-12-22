import { matchesGlob } from "node:path";
import { readShell } from "./shell-command.ts";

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
  "**/.env", "**/.env.*", "**/.envrc", "**/.dev.vars", "**/.dev.vars.*", "**/env.*",
  "**/*.pem", "**/*.key", "**/*.p12", "**/*.pfx", "**/*.keystore", "**/*.jks",
  "**/id_rsa*", "**/id_ed25519*", "**/id_ecdsa*", "**/id_dsa*",
  "**/.npmrc", "**/.netrc", "**/.pypirc", "**/.git-credentials", "**/.pgpass",
  "**/.aws/credentials", "**/.docker/config.json", "**/library/keychains/**",
  "**/kubeconfig", "**/kubeconfig.*", "**/*.kubeconfig", "**/.kube/config",
  "**/*.tfstate", "**/*.tfstate.*",
  "**/*secret*.json", "**/secrets.yml", "**/secrets.yaml", "**/credentials*.json",
  "**/*service-account*.json", "**/*service_account*.json", "**/*serviceaccount*.json", "**/*-adminsdk-*.json",
  "**/*.sql", "**/*.sql.gz", "**/*.sqlite", "**/*.sqlite3", "**/*.db",
];

/**
 * Names the patterns above catch that are safe: public halves of key pairs, source code
 * that reads the environment, and the SQL that describes a database rather than its rows.
 */
const NOT_SENSITIVE = [
  "**/id_*.pub",
  "**/env.{ts,tsx,js,jsx,mjs,cjs,mts,cts,py,go,rs,rb,php}", "**/env.d.ts",
  "**/migrations/**/*.sql", "**/schema.sql",
];

export const DEFAULT_RULES: readonly Rule[] = [
  { effect: "allow", action: "read", pattern: "**" },
  ...SENSITIVE.map((pattern): Rule => ({ effect: "ask", action: "read", pattern })),
  ...NOT_SENSITIVE.map((pattern): Rule => ({ effect: "allow", action: "read", pattern })),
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
  !NOT_SENSITIVE.some((p) => matchesPath(path, p)) && SENSITIVE.some((p) => matchesPath(path, p));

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

function matches(rule: Rule, target: string, parts: readonly string[]): boolean {
  if (rule.action !== "shell") return matchesPath(target, rule.pattern);
  if (rule.pattern === "*" || rule.pattern === target) return true;
  // "git status*" must not allow "git status; rm -rf ~". Denying and asking are safe to match loosely.
  if (rule.effect === "allow" && COMPOUND.test(target)) return false;
  const source = rule.pattern.split("*").map(RegExp.escape).join("[\\s\\S]*");
  const pattern = new RegExp(`^${source}$`);
  if (pattern.test(target)) return true;
  return rule.effect !== "allow" && parts.some((part) => pattern.test(part));
}

/** Any matching deny wins. Otherwise the last matching rule does. No match means ask. */
export function decide(rules: readonly Rule[], action: Action, target: string): Effect {
  const shell = action === "shell" ? readShell(target) : null;
  const hits = rules.filter((rule) => rule.action === action && matches(rule, target, shell?.parts ?? []));
  if (hits.some((rule) => rule.effect === "deny")) return "deny";
  const effect = hits.at(-1)?.effect ?? "ask";
  if (effect !== "allow" || !shell) return effect;
  // Allowing `find` doesn't allow what `find` is told to run.
  if (shell.unsure || shell.run.some((command) => decide(rules, "shell", command) !== "allow")) return "ask";
  return effect;
}
