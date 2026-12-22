/** Deploy sessions and history. Built by `hosting-builder`. */

export interface Detected {
  /** "Vite", "Next.js", "Astro", "Static site" or "Node project". */
  framework: string;
  scripts: string[];
  /** Empty when there's nothing to build. */
  build: string;
  /** The folder of built files, relative to the project. "." is the project itself. */
  output: string;
  note?: string;
}

/** One command a deploy would run on this computer, and where it came from. */
export interface DeployCommand {
  text: string;
  source: string;
}

export interface DeployCommands {
  commands: DeployCommand[];
  /** Every command here was approved before for this project. */
  approved: boolean;
}

export interface DeployProvider {
  id: string;
  name: string;
  /** Signed in and, when it needs one, with its command-line tool installed. */
  ready: boolean;
  account?: string;
  problem?: string;
  signIn: string;
  pays: string;
  /** Has a preview separate from the live site. */
  preview: boolean;
  /** Set when the tool it deploys with isn't on this computer. */
  install?: string;
  docs: string;
}

export interface DeployRun {
  provider: string;
  name: string;
  production: boolean;
  state: "running" | "done" | "failed";
  lines: string[];
  url?: string;
}

export interface DeploySession {
  id: string;
  folder: string;
  name: string;
  detected: Detected;
  providers: DeployProvider[];
  run: DeployRun | null;
}

export interface DeployRecord {
  id: string;
  provider: string;
  providerName: string;
  project: string;
  url: string | null;
  state: "done" | "failed";
  production: boolean;
  /** ISO time. */
  time: string;
  folder: string;
  problem?: string;
}
