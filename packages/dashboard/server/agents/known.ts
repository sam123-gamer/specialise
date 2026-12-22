import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { access, constants, stat } from "node:fs/promises";
import { delimiter, join, isAbsolute } from "node:path";
import { promisify } from "node:util";
import { commandEnvironment } from "@specialise/engine";
import type { Abilities, AgentInfo } from "../../shared/types.ts";
import type { Command } from "./acp.ts";

export const ENGINE_ABILITIES: Abilities = { steer: true, pause: true, undo: true, subAgents: true, model: true };
const CLAUDE_ABILITIES: Abilities = { steer: true, pause: false, undo: false, subAgents: false, model: false };
const ACP_ABILITIES: Abilities = { steer: false, pause: false, undo: false, subAgents: false, model: false };

const ASK = { "*": "ask", edit: "ask", bash: "ask", webfetch: "ask" };

/**
 * Makes OpenCode ask before it acts. Checked against OpenCode 1.19.6.
 * A project's own config is switched off: its agent permissions would outrank ours, and it can also add plugins that run code.
 * The user's global config stays, and the same rules are repeated for each built-in agent because agent rules come last.
 */
export const OPENCODE_ASK: Record<string, string> = {
  OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  OPENCODE_PERMISSION: JSON.stringify(ASK),
  OPENCODE_CONFIG_CONTENT: JSON.stringify({
    default_agent: "build",
    agent: { build: { permission: ASK }, general: { permission: ASK }, plan: { permission: { ...ASK, edit: "deny" } } },
  }),
};

/** Agents that speak the Agent Client Protocol. Start commands come from its public registry. */
const ACP: { id: string; name: string; command: string; args: string[]; docs: string; help: string;
  env?: Record<string, string>;
  /** We have no checked way to make it ask, so its own permission settings decide. The Rules page says so. */
  ownPermissions?: true;
}[] = [
  { id: "codex", name: "Codex", command: "codex-acp", args: [], docs: "https://github.com/agentclientprotocol/codex-acp", help: "npm install -g @agentclientprotocol/codex-acp", ownPermissions: true },
  { id: "opencode", name: "OpenCode", command: "opencode", args: ["acp"], docs: "https://opencode.ai", help: "npm install -g opencode-ai", env: OPENCODE_ASK },
  { id: "gemini", name: "Gemini CLI", command: "gemini", args: ["--acp", "--approval-mode", "default"], docs: "https://geminicli.com", help: "npm install -g @google/gemini-cli", ownPermissions: true },
  { id: "copilot", name: "GitHub Copilot", command: "copilot", args: ["--acp"], docs: "https://github.com/features/copilot/cli/", help: "npm install -g @github/copilot", ownPermissions: true },
  { id: "cursor", name: "Cursor", command: "cursor-agent", args: ["acp"], docs: "https://cursor.com/docs/cli/acp", help: "", ownPermissions: true },
  { id: "goose", name: "goose", command: "goose", args: ["acp"], docs: "https://block.github.io/goose/", help: "", env: { GOOSE_MODE: "approve" }, ownPermissions: true },
  { id: "qwen", name: "Qwen Code", command: "qwen", args: ["--acp"], docs: "https://qwenlm.github.io/qwen-code-docs/en/users/overview", help: "npm install -g @qwen-code/qwen-code", ownPermissions: true },
  { id: "kimi", name: "Kimi Code", command: "kimi", args: ["acp"], docs: "https://moonshotai.github.io/kimi-code/", help: "npm install -g @moonshot-ai/kimi-code", ownPermissions: true },
  { id: "cline", name: "Cline", command: "cline", args: ["--acp"], docs: "https://cline.bot/cli", help: "npm install -g cline", ownPermissions: true },
];

export async function findCommand(name: string): Promise<string | null> {
  const folders = new Set([...(process.env.PATH ?? "").split(delimiter), join(homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"]);
  for (const folder of folders) {
    if (!isAbsolute(folder)) continue;
    const path = join(folder, name + (process.platform === "win32" ? ".exe" : ""));
    if (await access(path, constants.X_OK).then(() => stat(path)).then(s => s.isFile()).catch(() => false)) return path;
  }
  return null;
}

export function claudeEnvironment() {
  const env = commandEnvironment();
  for (const name of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDE_CONFIG_DIR", "CLAUDE_CODE_OAUTH_TOKEN"]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  return env;
}

export function parseLogin(status: string): boolean | undefined {
  try {
    const value = JSON.parse(status).loggedIn;
    return typeof value === "boolean" ? value : undefined;
  } catch { return undefined; }
}

async function output(command: string, args: string[]): Promise<string> {
  // Some commands report a failed check through their exit code but still print the answer.
  return promisify(execFile)(command, args, { env: claudeEnvironment(), cwd: homedir(), timeout: 10_000 })
    .then(({ stdout }) => stdout, (error: { stdout?: string }) => error.stdout ?? "");
}

async function claudeCode(): Promise<AgentInfo> {
  const path = await findCommand("claude");
  const base = {
    id: "claude-code", name: "Claude Code", level: "full" as const, docs: "https://code.claude.com/docs", abilities: CLAUDE_ABILITIES,
  };
  if (!path) return { ...base, installed: false, help: "npm install -g @anthropic-ai/claude-code" };
  const [version, status] = await Promise.all([output(path, ["--version"]), output(path, ["auth", "status", "--json"])]);
  const signedIn = parseLogin(status);
  return {
    ...base, executable: path, installed: true, version: version.trim().split(" ")[0] ?? "", help: "claude auth login",
    ...(signedIn === undefined ? {} : { signedIn }),
  };
}

export async function findAgents(): Promise<AgentInfo[]> {
  return Promise.all([
    claudeCode(),
    ...ACP.map(async ({ id, name, command, docs, help }): Promise<AgentInfo> => ({
      id, name, level: "full", docs, help, installed: (await findCommand(command)) !== null, abilities: ACP_ABILITIES,
    })),
  ]);
}

export const abilitiesOf = (agent: string): Abilities =>
  agent === "engine" ? ENGINE_ABILITIES : agent === "claude-code" ? CLAUDE_ABILITIES : ACP_ABILITIES;

export const agentName = (id: string): string =>
  id === "engine" ? "SPECIALISE" : id === "claude-code" ? "Claude Code" : ACP.find((agent) => agent.id === id)?.name ?? id;

export async function acpCommand(id: string): Promise<Command> {
  const agent = ACP.find((candidate) => candidate.id === id);
  const command = agent && await findCommand(agent.command);
  if (!agent || !command) throw new Error(`${agentName(id)} isn't installed on this computer.`);
  return { command, args: agent.args, ...(agent.env ? { env: agent.env } : {}) };
}
