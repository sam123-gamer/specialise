import { randomUUID } from "node:crypto";
import { Client, StreamableHTTPClientTransport, UnauthorizedError } from "@modelcontextprotocol/client";
import type { OAuthClientProvider } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { commandEnvironment, type KeyStore, type Tool } from "@specialise/engine";
import type { ConnectorInfo } from "../shared/types.ts";
import type { Store } from "./store.ts";

/** How a connector is remembered. Its keys and sign-in are in the keychain instead. */
export type SavedConnector = { id: string; name: string; on: boolean; toolsOff: string[] } & (
  | { kind: "http"; url: string }
  | { kind: "command"; command: string; args: string[] }
);

interface Secrets {
  /** Sent as `Authorization: Bearer`, for services that use a key instead of a sign-in. */
  token?: string;
  env?: Record<string, string>;
  client?: Parameters<NonNullable<OAuthClientProvider["saveClientInformation"]>>[0];
  redirect?: string;
  tokens?: Parameters<OAuthClientProvider["saveTokens"]>[0];
}

interface Live {
  state: ConnectorInfo["state"];
  problem?: string;
  signInUrl?: string;
  client?: Client;
  tools: Awaited<ReturnType<Client["listTools"]>>["tools"];
}

const CONNECT_MS = 45_000;
const CALL_MS = 120_000;
const MAX_OUTPUT = 30_000;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const isLocal = (url: URL) => ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);

export function checkAddress(address: string): string {
  const url = new URL(address);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLocal(url))) throw new Error("Use an https address.");
  return url.href;
}

/** Keeps one sign-in: the app's registration with the service, and the tokens it gave us. */
class SignIn implements OAuthClientProvider {
  readonly redirectUrl: string;
  readonly expected = randomUUID();
  url: string | null = null;
  #verifier = "";
  #discovery: Parameters<NonNullable<OAuthClientProvider["saveDiscoveryState"]>>[0] | undefined;
  readonly #secrets: Secrets;
  readonly #save: (secrets: Secrets) => Promise<void>;

  constructor(redirectUrl: string, secrets: Secrets, save: (secrets: Secrets) => Promise<void>) {
    this.redirectUrl = redirectUrl;
    this.#secrets = secrets;
    this.#save = save;
    // A registration made for another address would be refused at the sign-in page.
    if (secrets.redirect !== redirectUrl) delete secrets.client;
  }

  get clientMetadata() {
    return {
      client_name: "SPECIALISE", redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none",
    };
  }
  state() { return this.expected; }
  clientInformation() { return this.#secrets.client; }
  async saveClientInformation(client: NonNullable<Secrets["client"]>) {
    Object.assign(this.#secrets, { client, redirect: this.redirectUrl });
    await this.#save(this.#secrets);
  }
  tokens() { return this.#secrets.tokens; }
  async saveTokens(tokens: NonNullable<Secrets["tokens"]>) {
    this.#secrets.tokens = tokens;
    await this.#save(this.#secrets);
  }
  redirectToAuthorization(url: URL) {
    // The address comes from the service, so make sure it's a web page before anyone opens it.
    this.url = checkAddress(url.href);
  }
  saveCodeVerifier(verifier: string) { this.#verifier = verifier; }
  codeVerifier() { return this.#verifier; }
  /** Lets the library check that the answer comes from the server we sent the user to. */
  saveDiscoveryState(state: Parameters<NonNullable<OAuthClientProvider["saveDiscoveryState"]>>[0]) { this.#discovery = state; }
  discoveryState() { return this.#discovery; }
}

/** Tool names go to every model provider, and most allow only these characters and 64 of them. */
const toolName = (connector: string, tool: string) => `${connector}__${tool}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);

export class Connectors {
  readonly #store: Store;
  readonly #keys: KeyStore;
  readonly #redirectUrl: () => string;
  readonly #changed: () => void;
  readonly #live = new Map<string, Live>();
  readonly #signIns = new Map<string, { id: string; transport: StreamableHTTPClientTransport }>();

  constructor(options: { store: Store; keys: KeyStore; redirectUrl(): string; changed(): void }) {
    this.#store = options.store;
    this.#keys = options.keys;
    this.#redirectUrl = options.redirectUrl;
    this.#changed = options.changed;
  }

  #saved(): SavedConnector[] {
    return this.#store.setting<SavedConnector[]>("connectors", []);
  }

  #find(id: string): SavedConnector {
    const saved = this.#saved().find((connector) => connector.id === id);
    if (!saved) throw new Error("That connector was removed.");
    return saved;
  }

  #update(id: string, change: Partial<SavedConnector>): void {
    this.#store.saveSetting("connectors", this.#saved().map((saved) => (saved.id === id ? { ...saved, ...change } : saved)));
  }

  async #secrets(id: string): Promise<Secrets> {
    const text = await this.#keys.get(`connector-${id}`);
    return text ? JSON.parse(text) as Secrets : {};
  }

  list(): ConnectorInfo[] {
    return this.#saved().map((saved) => {
      const live = this.#live.get(saved.id);
      return {
        id: saved.id, name: saved.name, kind: saved.kind,
        address: saved.kind === "http" ? saved.url : [saved.command, ...saved.args].join(" "),
        state: saved.on ? live?.state ?? "connecting" : "off",
        ...(live?.problem ? { problem: live.problem } : {}), ...(live?.signInUrl ? { signInUrl: live.signInUrl } : {}),
        tools: (live?.tools ?? []).map(({ name, description = "" }) => ({ name, description, on: !saved.toolsOff.includes(name) })),
      };
    });
  }

  startAll(): void {
    for (const { id, on } of this.#saved()) if (on) void this.connect(id);
  }

  async closeAll(): Promise<void> {
    await Promise.allSettled([...this.#live.values()].map(({ client }) => client?.close()));
  }

  async add(input: { name: string; token?: string; env?: Record<string, string> } & ({ kind: "http"; url: string } | { kind: "command"; command: string; args: string[] })): Promise<string> {
    const base = input.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "connector";
    const taken = new Set(this.#saved().map(({ id }) => id));
    let id = base;
    for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
    const { token, env, ...rest } = input;
    const where = rest.kind === "http" ? { kind: rest.kind, url: checkAddress(rest.url) } : { kind: rest.kind, command: rest.command, args: rest.args };
    if (token || env) await this.#keys.set(`connector-${id}`, JSON.stringify({ ...(token ? { token } : {}), ...(env ? { env } : {}) }));
    this.#store.saveSetting("connectors", [...this.#saved(), { id, name: input.name, on: true, toolsOff: [], ...where }]);
    this.#store.log("connector", `Added ${input.name}`);
    await this.connect(id);
    return id;
  }

  async remove(id: string): Promise<void> {
    const { name } = this.#find(id);
    await this.#close(id);
    await this.#keys.remove(`connector-${id}`);
    this.#store.saveSetting("connectors", this.#saved().filter((saved) => saved.id !== id));
    this.#store.log("connector", `Removed ${name}`);
    this.#changed();
  }

  async turn(id: string, on: boolean): Promise<void> {
    this.#update(id, { on });
    if (on) await this.connect(id);
    else {
      await this.#close(id);
      this.#changed();
    }
  }

  turnTool(id: string, tool: string, on: boolean): void {
    const { toolsOff } = this.#find(id);
    this.#update(id, { toolsOff: on ? toolsOff.filter((name) => name !== tool) : [...new Set([...toolsOff, tool])] });
    this.#changed();
  }

  async #close(id: string): Promise<void> {
    const live = this.#live.get(id);
    this.#live.delete(id);
    for (const [state, signIn] of this.#signIns) if (signIn.id === id) this.#signIns.delete(state);
    await live?.client?.close().catch(() => {});
  }

  async connect(id: string): Promise<void> {
    const saved = this.#find(id);
    await this.#close(id);
    const live: Live = { state: "connecting", tools: [] };
    this.#live.set(id, live);
    this.#changed();
    let signIn: SignIn | null = null;
    let transport: StreamableHTTPClientTransport | StdioClientTransport | null = null;
    const client = new Client({ name: "specialise", version: "0.1.0" });
    try {
      const secrets = await this.#secrets(id);
      if (saved.kind === "command") {
        transport = new StdioClientTransport({ command: saved.command, args: saved.args, env: { ...commandEnvironment(), ...secrets.env }, stderr: "ignore" });
      } else {
        if (!secrets.token) signIn = new SignIn(this.#redirectUrl(), secrets, (next) => this.#keys.set(`connector-${id}`, JSON.stringify(next)));
        transport = new StreamableHTTPClientTransport(new URL(saved.url), secrets.token
          ? { requestInit: { headers: { authorization: `Bearer ${secrets.token}` } } }
          : { authProvider: signIn as SignIn });
      }
      await client.connect(transport, { timeout: CONNECT_MS });
      const tools = (await client.listTools({}, { timeout: CONNECT_MS })).tools;
      if (this.#live.get(id) !== live) return void client.close(); // Turned off or replaced meanwhile.
      client.onclose = () => {
        if (this.#live.get(id) !== live || live.state !== "ready") return;
        Object.assign(live, { state: "failed", problem: `${saved.name} closed the connection.`, tools: [] });
        this.#changed();
      };
      Object.assign(live, { state: "ready", client, tools });
    } catch (error) {
      void client.close().catch(() => {});
      if (this.#live.get(id) !== live) return;
      if (signIn?.url && transport instanceof StreamableHTTPClientTransport) {
        this.#signIns.set(signIn.expected, { id, transport });
        Object.assign(live, { state: "sign-in", signInUrl: signIn.url });
      } else {
        const refused = error instanceof UnauthorizedError || /401|403|unauthori[sz]ed/i.test(messageOf(error));
        Object.assign(live, {
          state: "failed",
          problem: refused ? `${saved.name} didn't accept the key or sign-in.`
            : /ENOENT/.test(messageOf(error)) && saved.kind === "command" ? `Couldn't find ${saved.command}. Check that it's installed.`
            : messageOf(error).slice(0, 300),
        });
      }
    }
    this.#changed();
  }

  /** Called when the service sends the user back after signing in. Each sign-in works once. */
  async finishSignIn(params: URLSearchParams): Promise<string> {
    const state = params.get("state") ?? "";
    const signIn = this.#signIns.get(state);
    if (!signIn) throw new Error("This sign-in has expired. Start it again from Connections.");
    this.#signIns.delete(state);
    const { name } = this.#find(signIn.id);
    const refused = params.get("error_description") ?? params.get("error");
    if (refused !== null) {
      Object.assign(this.#live.get(signIn.id) ?? {}, { state: "failed", problem: `${name} said: ${refused.slice(0, 200)}`, signInUrl: undefined });
      this.#changed();
      throw new Error(`${name} didn't finish signing in.`);
    }
    await signIn.transport.finishAuth(params);
    this.#store.log("connector", `Signed in to ${name}`);
    await this.connect(signIn.id);
    return name;
  }

  /** The tools agents may use. Each call still goes through the rules, as `connector/tool`. */
  tools(): Tool[] {
    return this.#saved().flatMap((saved) => {
      const live = this.#live.get(saved.id);
      if (!saved.on || live?.state !== "ready") return [];
      return live.tools.filter(({ name }) => !saved.toolsOff.includes(name)).map((tool): Tool => ({
        spec: {
          name: toolName(saved.id, tool.name),
          description: `${saved.name}: ${tool.description ?? tool.name}`.slice(0, 4000),
          inputSchema: tool.inputSchema as Record<string, unknown>,
        },
        prepare: async (input) => ({
          proposal: {
            action: "connector", target: `${saved.id}/${tool.name}`,
            preview: JSON.stringify(input, null, 2), reversible: false,
          },
          execute: async (_runId, signal) => {
            const { client } = this.#live.get(saved.id) ?? {};
            if (!client) throw new Error(`${saved.name} isn't connected any more.`);
            const result = await client.callTool(
              { name: tool.name, arguments: (input ?? {}) as Record<string, unknown> }, { signal, timeout: CALL_MS },
            );
            const text = ((result.content ?? []) as { type: string; text?: string }[])
              .map((part) => (part.type === "text" ? part.text ?? "" : `[${part.type} left out]`)).join("\n")
              || (result.structuredContent ? JSON.stringify(result.structuredContent) : "(no output)");
            const short = text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n\n[${text.length - MAX_OUTPUT} characters left out]` : text;
            if (result.isError) throw new Error(short);
            return short;
          },
        }),
      }));
    });
  }
}
