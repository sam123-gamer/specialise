/** Hosting, DNS and registrar accounts. Built by `hosting-builder`. */

export type HostRole = "hosting" | "dns" | "registrar";

/** Where to make a token, and exactly what to allow. */
export interface TokenHelp {
  url: string;
  /** The permissions to tick, in the provider's own words. */
  permissions: string[];
  /** Some providers hand out a pair, such as Porkbun's API key and secret key. */
  secret?: string;
}

export interface HostProvider {
  id: string;
  name: string;
  roles: HostRole[];
  /** cli: signs in with its own command-line tool. oauth: a browser sign-in. token: a pasted token, the last resort. */
  signIn: "cli" | "oauth" | "token";
  cli?: { command: string; installed: boolean; signInCommand: string };
  connected: boolean;
  account?: string;
  /** Set when a sign-in stopped working. */
  problem?: string;
  docs: string;
  abilities: { deploy: boolean; projects: boolean; dns: boolean };
  /** Why this sign-in was chosen over the others, in one or two sentences. */
  why: string;
  /** How it's connected right now. */
  via?: "cli" | "token";
  /** For a pasted token: where to make it and what to allow. Also set when the CLI sign-in can't cover everything. */
  token?: TokenHelp;
  /** Cloudflare's own sign-in can't change DNS, so DNS needs a separate token. */
  dnsToken?: { connected: boolean; help: TokenHelp };
  /** How DNS changes land: all at once, or one at a time stopping at the first failure. */
  dnsChanges?: "atomic" | "steps";
  /** Whether undo can find the records it added. */
  dnsUndo?: boolean;
  /** A sign-in that's running now, with what it printed for the person to follow. */
  waiting?: { command: string; url?: string; code?: string; since: string };
  /** Set when the sign-in has to be run by hand in Terminal, such as one that asks for a password. */
  runYourself?: string;
}

/** A site, app or project on a hosting provider. */
export interface HostSite {
  provider: string;
  providerName: string;
  id: string;
  name: string;
  url: string | null;
  /** ISO time or milliseconds, when the provider says. */
  updatedAt: string | number | null;
  /** The provider's own word, such as Worker, Pages, Static site or Web service. */
  kind?: string;
  state?: string;
  /** upload: send a folder from this computer. redeploy: start a new build of what's already there. */
  deploy: "upload" | "redeploy" | null;
}

export interface HostZone {
  provider: string;
  providerName: string;
  id: string;
  name: string;
  status: string;
  account: string;
  draft: number;
  /** atomic: everything or nothing. steps: one at a time, stopping at the first failure. */
  changes: "atomic" | "steps";
  proxy: boolean;
}

/** What `connectHost` did. */
export type HostConnect =
  | { state: "connected"; provider: HostProvider }
  /** A browser sign-in started. It finishes by itself, and the page hears "hosts" when it does. */
  | { state: "waiting"; command: string; url?: string; code?: string }
  /** The person has to run this in Terminal, then press connect again. */
  | { state: "run-yourself"; command: string; why: string }
  | { state: "install"; command: string; docs: string }
  | { state: "needs-token"; help: TokenHelp };
