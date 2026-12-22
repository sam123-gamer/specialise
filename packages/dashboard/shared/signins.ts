/** Sign-ins for agents and models. Built by `signin-builder`. */

export interface SignIn {
  id: string;
  name: string;
  kind: "agent" | "models";
  /** cli: its own command-line sign-in. oauth: a browser sign-in SPECIALISE runs. token: a pasted key, the last resort. none: nothing needed. */
  how: "cli" | "oauth" | "token" | "none";
  installed: boolean;
  signedIn: boolean;
  /** The account or plan, when the tool says. */
  account?: string;
  /** Who pays, in plain words, such as "Your Claude plan". */
  billing: string;
  /** The exact command a sign-in runs, shown before it runs. */
  command?: string;
  help: string;
  docs: string;
}
