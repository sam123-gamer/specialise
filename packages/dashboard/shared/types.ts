/** What the local service and the web page say to each other. */
import type { EngineEvent, EngineState, ProposedAction, RunStatus } from "@specialise/engine";

export interface Abilities {
  steer: boolean;
  pause: boolean;
  undo: boolean;
  /** Whether single sub-agents can be stopped and guided. */
  subAgents: boolean;
  /** Whether the model is chosen here rather than by the agent itself. */
  model: boolean;
}

export interface SubAgent {
  id: string;
  title: string;
  state: EngineState;
}

export interface Chat {
  id: string;
  title: string;
  folder: string;
  /** `engine`, or the id of a connected agent. */
  agent: string;
  provider: string | null;
  model: string | null;
  state: EngineState;
  /** How the latest task ended. `interrupted` means the app closed while it ran. */
  status: RunStatus | "new" | "running" | "interrupted";
  /** The latest step, for showing what it's doing. */
  doing: string;
  createdAt: string;
  updatedAt: string;
  tokensIn: number;
  tokensOut: number;
  subAgents: SubAgent[];
  abilities: Abilities;
}

export type ChatEvent = EngineEvent & { n: number };

export interface Approval {
  id: string;
  chatId: string;
  callId: string;
  agent?: string;
  proposal: ProposedAction;
  askedAt: string;
}

export interface Project {
  path: string;
  name: string;
}

export interface ProviderInfo {
  id: string;
  name: string;
  access: "local" | "none" | "free" | "trial" | "paid";
  kind: "openai" | "ollama" | "anthropic";
  docs: string;
  note?: string;
  /** Settings its address needs, such as an account ID. */
  settings: string[];
  needsKey: boolean;
  connected: "key" | "environment" | "ready" | null;
  custom: boolean;
}

export interface AgentInfo {
  id: string;
  name: string;
  level: "complete" | "full";
  installed: boolean;
  version?: string;
  signedIn?: boolean;
  executable?: string;
  /** How to install it or sign in. */
  help: string;
  docs: string;
  abilities: Abilities;
}

export interface ServiceInfo {
  id: "vercel" | "cloudflare";
  connected: boolean;
  account?: string;
  /** Set when a saved token stopped working. */
  problem?: string;
}

export interface ConnectorInfo {
  id: string;
  name: string;
  kind: "http" | "command";
  address: string;
  state: "off" | "connecting" | "ready" | "sign-in" | "failed";
  problem?: string;
  signInUrl?: string;
  tools: { name: string; description: string; on: boolean }[];
}

export interface DnsFields {
  type: string;
  name: string;
  content: string;
  /** Seconds. 1 means automatic. */
  ttl: number;
  proxied?: boolean;
  priority?: number;
  comment?: string;
}

export interface DnsRecord extends DnsFields {
  id: string;
  proxiable: boolean;
  /** Parts of records such as SRV and CAA, which can't be written as one line of text. */
  data?: unknown;
}

export type DnsChange = { id: string; by: string | null; risks: string[] } & (
  | { kind: "add"; after: DnsFields & { data?: unknown } }
  | { kind: "edit"; before: DnsRecord; after: DnsFields }
  | { kind: "delete"; before: DnsRecord }
);

export interface DnsApplied {
  id: string;
  zoneId: string;
  zoneName: string;
  at: string;
  changes: DnsChange[];
}

export interface Zone {
  id: string;
  name: string;
  status: string;
  account: string;
  accountId: string;
  draft: number;
}

export interface Deployment {
  id: string;
  name: string;
  projectId: string | null;
  url: string | null;
  state: string;
  production: boolean;
  createdAt: number;
  canRollBack: boolean;
  problem?: string;
}

export interface VercelProject {
  id: string;
  name: string;
  framework: string | null;
  updatedAt: number;
  live: string | null;
}

export interface Activity {
  at: string;
  kind: string;
  title: string;
  detail: string;
  chatId: string | null;
}

/** What agents did on one day, in this computer's time zone. */
export interface DayTotals {
  /** Like 2026-12-20. */
  day: string;
  runs: number;
  finished: number;
  tokensIn: number;
  tokensOut: number;
}

export interface Overview {
  chats: Chat[];
  approvals: Approval[];
  projects: Project[];
  /** Whether keys are saved, or last only until the app closes. */
  keysSaved: boolean;
  defaults: { provider: string | null; model: string | null; folder: string | null };
}

export type Live =
  | { type: "chat"; chat: Chat }
  | { type: "chat_removed"; id: string }
  | { type: "event"; chatId: string; event: ChatEvent }
  | { type: "approvals"; approvals: Approval[] }
  /** Something outside chats changed, so any page showing it should ask again. */
  | { type: "changed"; what: "connections" | "connectors" | "dns" | "deploys" | "projects" | "rules" | "usage" | "hosts" | "signins" | "account" }
  /** A reading of how busy the computer is. */
  | { type: "machine"; sample: import("./machine.ts").MachineSample }
  /** A deploy from the deploy page: a line of its log, or how it ended. */
  | { type: "deploy"; session: string; line?: string; state: "running" | "done" | "failed"; url?: string }
  | { type: "download"; model: string; status: string; completed: number; total: number; error?: string }
  /** Output from the user's own command in a chat's Terminal tab. `at` is where `text` starts in the whole output. */
  | { type: "terminal"; chatId: string; run: string; at: number; text: string; ended?: TerminalEnd };

export interface TerminalEnd {
  /** The exit code, or null when it was ended by a signal. */
  code: number | null;
  reason: "exited" | "stopped" | "timeout" | "limit" | "failed";
  seconds: number;
  problem?: string;
}

export interface TerminalRun {
  id: string;
  command: string;
  folder: string;
  startedAt: string;
  output: string;
  ended: TerminalEnd | null;
}
