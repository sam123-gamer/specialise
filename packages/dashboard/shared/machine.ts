/** What SPECIALISE finds on this computer. Built by `machine-builder`; read by onboarding and the Device page. */

export interface MachineScan {
  at: string;
  hardware: {
    model: string;
    chip: string;
    cores: { total: number; performance: number | null; efficiency: number | null };
    gpuCores: number | null;
    /** Bytes. */
    memory: number;
    displays: string[];
  };
  system: { name: string; version: string; arch: string };
  /** Bytes. */
  disk: { total: number; free: number };
  battery: { percent: number; charging: boolean } | null;
  /** Programming tools such as node, git and python, with versions when found. */
  runtimes: { name: string; version: string | null }[];
  editors: { name: string; path: string }[];
  /** Git projects found in the usual folders, newest first. */
  projects: { name: string; path: string; kind: string; updatedAt: string }[];
  ollama: { installed: boolean; running: boolean; models: { name: string; size: number }[] };
  docker: { installed: boolean; running: boolean };
}

/** One reading of how busy the computer is. Sent live while a page watches. */
export interface MachineSample {
  at: string;
  /** 0 to 100. */
  cpu: number;
  /** 0 to 100, or null where it can't be read. */
  gpu: number | null;
  /** Bytes. */
  memory: { used: number; total: number };
  /** Bytes per second. */
  network: { down: number; up: number };
  disk: { free: number; total: number };
  battery: { percent: number; charging: boolean } | null;
  load: [number, number, number];
}

/** Tokens sent fresh, tokens written, tokens read back from the cache, and model requests. */
export interface UsageTotals { input: number; output: number; cached: number; requests: number }

/** What a coding agent on this computer has done, read from its own local records. Never message text. */
export interface AgentUsage {
  id: string;
  name: string;
  found: boolean;
  /** Where the records were read, such as ~/.claude/projects. */
  source: string;
  /** Sessions with any activity in the last 7 days. */
  sessions: number;
  lastActive: string | null;
  today: UsageTotals;
  /** Today and the 6 days before it. */
  week: UsageTotals;
  /** The last 14 days, oldest first, in this computer's time zone. `input` leaves out tokens read from the cache. */
  byDay: { day: string; input: number; output: number }[];
  /** The most used models over the last 14 days, by input plus output tokens. At most 5. */
  models: { model: string; tokens: number }[];
  /** Why usage couldn't be read, when it couldn't. */
  note?: string;
}

/** What `watchMachine` answers. Live samples arrive as `{ type: "machine" }` messages until `until`, unless asked again. */
export interface MachineWatch {
  until: string;
  /** Milliseconds between samples. */
  every: number;
  /** The latest sample, if one was taken in the last few seconds. */
  sample: MachineSample | null;
}
