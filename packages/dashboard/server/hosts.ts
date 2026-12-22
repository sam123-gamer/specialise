import { looksLikeKey, type KeyStore } from "@specialise/engine";
import { z } from "zod";
import type { HostConnect, HostProvider, HostSite, HostZone } from "../shared/hosts.ts";
import type { App } from "./api.ts";
import { Cloudflare } from "./cloudflare.ts";
import { ChangeInput, type Dns } from "./dns.ts";
import { CATALOG, type Meta } from "./hosts/catalog.ts";
import { RUNNERS } from "./deploy/runners.ts";
import { DNS } from "./hosts/dns.ts";
import { onPath, run, tokenFrom } from "./hosts/kit.ts";
import { SITES } from "./hosts/sites.ts";
import type { Credential, DnsApi } from "./hosts/types.ts";
import type { Services } from "./services.ts";
import type { Store } from "./store.ts";

const CHECK_MS = 10_000;
const FRESH_MS = 5 * 60_000;
type Failure = { provider: string; message: string };

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const withTimeout = <T>(work: Promise<T>, what: string): Promise<T> =>
  Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what} took too long to answer.`)), CHECK_MS).unref())]);

export interface HostsOptions {
  store: Store;
  keys: KeyStore;
  services: Services;
  dns: Dns;
  changed(): void;
  /** API addresses to use instead of the real ones. For tests against stand-ins. */
  addresses?: Record<string, string>;
}

/** Every hosting and DNS account, behind one interface. Tokens are read here and go only to that provider's adapter. */
export class Hosts {
  readonly #o: HostsOptions;
  readonly #status = new Map<string, { at: number; account?: string; problem?: string }>();

  constructor(options: HostsOptions) {
    this.#o = options;
    options.dns.route((zoneId) => this.#dnsFor(zoneId));
  }

  #meta(id: string): Meta {
    const found = CATALOG.find((meta) => meta.id === id);
    if (!found) throw new Error("That provider isn't one Specialise knows.");
    return found;
  }

  /** How this provider is connected, or null. */
  #via(id: string): "cli" | "token" | null {
    if (id === "vercel") return this.#o.services.connected("vercel") ? "token" : null;
    const saved = this.#o.store.setting<string | false>(`host:${id}`, false);
    if (id === "cloudflare") return saved === "cli" ? "cli" : this.#o.services.connected("cloudflare") ? "token" : null;
    return saved === "cli" || saved === "token" ? saved : null;
  }

  /** The token to use now. A CLI's token is asked for each time, because those tokens expire. */
  async #credential(id: string, dns = false): Promise<Credential> {
    const meta = this.#meta(id);
    const base = this.#o.addresses?.[id];
    const via = this.#via(id);
    if (via === null) throw new Error(`${meta.name} isn't connected.`);
    if (id === "vercel") return { secret: this.#o.services.tokenOf("vercel") ?? "", base, team: this.#o.services.team() };
    if (id === "cloudflare" && (dns || via === "token")) {
      const secret = this.#o.services.tokenOf("cloudflare");
      if (secret) return { secret, base };
      throw new Error("Cloudflare's own sign-in can't change DNS. Add a scoped token for DNS.");
    }
    if (via === "cli" && meta.cli?.tokenArgs) return { secret: tokenFrom(await run(meta.cli.command, meta.cli.tokenArgs)), base };
    const secret = await this.#o.keys.get(`host-${id}`);
    if (secret === undefined) throw new Error(`${meta.name} isn't connected.`);
    return { secret, base };
  }

  async #probe(id: string, cred: Credential): Promise<string> {
    if (id === "cloudflare") {
      const accounts = await new Cloudflare(cred.secret, cred.base).accounts();
      return accounts.length === 1 ? accounts[0]?.name || "your account" : `${accounts.length} accounts`;
    }
    const site = SITES[id];
    if (site) return withTimeout(site(cred).account(), this.#meta(id).name);
    const dns = DNS[id];
    if (!dns) throw new Error("That provider has no API here.");
    const zones = await withTimeout(dns(cred).zones(), this.#meta(id).name);
    if (zones.length === 0) throw new Error("That token works but can't see any domains. Check what it's allowed to reach.");
    return zones.length === 1 ? zones[0]?.name ?? "" : `${zones.length} domains`;
  }

  /** The CLI-only providers: asked by running the tool. */
  async #cliProbe(id: string): Promise<string> {
    if (id === "firebase") {
      const { result } = z.object({ result: z.array(z.unknown()) }).parse(JSON.parse(await run("firebase", ["projects:list", "--json"])));
      return `${result.length} ${result.length === 1 ? "project" : "projects"}`;
    }
    const who = (await run("surge", ["whoami"])).replace(/\u001b\[[0-9;]*m/g, "").trim().split("\n").at(-1) ?? "";
    if (!who) throw new Error("Surge isn't signed in.");
    return who;
  }

  async #check(id: string): Promise<{ account?: string; problem?: string }> {
    const known = this.#status.get(id);
    if (known && Date.now() - known.at < FRESH_MS) return known;
    const meta = this.#meta(id);
    let outcome: { account?: string; problem?: string };
    try {
      outcome = { account: meta.cli && !meta.cli.tokenArgs && !meta.token ? await this.#cliProbe(id) : await this.#probe(id, await this.#credential(id)) };
    } catch (error) {
      outcome = { problem: messageOf(error) };
    }
    this.#status.set(id, { at: Date.now(), ...outcome });
    return outcome;
  }

  async list(): Promise<HostProvider[]> {
    return Promise.all(CATALOG.map(async (meta): Promise<HostProvider> => {
      const via = this.#via(meta.id);
      const state = via ? await this.#check(meta.id) : {};
      const installed = meta.cli ? onPath(meta.cli.command) !== null : false;
      return {
        id: meta.id, name: meta.name, roles: meta.roles, signIn: meta.signIn,
        ...(meta.cli ? { cli: { command: meta.cli.command, installed, signInCommand: meta.cli.signInCommand } } : {}),
        connected: via !== null, ...(state.account ? { account: state.account } : {}), ...(state.problem ? { problem: state.problem } : {}),
        docs: meta.docs, why: meta.why,
        abilities: { deploy: meta.id in RUNNERS, projects: meta.sites, dns: meta.dns !== undefined },
        ...(via ? { via } : {}), ...(meta.token ? { token: meta.token } : {}),
        ...(meta.id === "cloudflare" && meta.token ? { dnsToken: { connected: this.#o.services.connected("cloudflare"), help: meta.token } } : {}),
        ...(meta.dns ? { dnsChanges: meta.dns, dnsUndo: true } : {}),
      };
    }));
  }

  async connect(id: string, token?: string): Promise<HostConnect> {
    const meta = this.#meta(id);
    const done = async (via: "cli" | "token"): Promise<HostConnect> => {
      this.#status.delete(id);
      this.#o.store.log("service", `Connected ${meta.name}`);
      this.#o.changed();
      const provider = (await this.list()).find((one) => one.id === id);
      if (!provider) throw new Error("That provider isn't one Specialise knows.");
      return { state: "connected", provider: { ...provider, via } };
    };
    if (token !== undefined && token !== "") {
      if (!looksLikeKey(token)) throw new Error("That doesn't look like a token. Copy it again, without spaces.");
      if (id === "vercel" || id === "cloudflare") await this.#o.services.connect(id, token);
      else {
        await this.#probe(id, { secret: token, base: this.#o.addresses?.[id] });
        await this.#o.keys.set(`host-${id}`, token);
        this.#o.store.saveSetting(`host:${id}`, "token");
      }
      return done("token");
    }
    if (meta.cli) {
      if (onPath(meta.cli.command) === null) {
        return meta.token ? { state: "needs-token", help: meta.token }
          : { state: "install", command: meta.cli.install ?? `Install ${meta.cli.command}`, docs: meta.docs };
      }
      try {
        if (meta.cli.tokenArgs) await this.#probe(id, { secret: tokenFrom(await run(meta.cli.command, meta.cli.tokenArgs)), base: this.#o.addresses?.[id] });
        else await this.#cliProbe(id);
        this.#o.store.saveSetting(`host:${id}`, "cli");
        return done("cli");
      } catch (error) {
        // A sign-in that fails because nobody is signed in is the person's to do. Browser and password prompts can't run from here.
        if (error instanceof Error && error.cause === undefined && !/didn't print a token|sign in/i.test(error.message)) throw error;
        return { state: "run-yourself", command: meta.cli.signInCommand, why: `Run this in Terminal to sign in, then press Connect again. ${meta.why}` };
      }
    }
    if (meta.token) return { state: "needs-token", help: meta.token };
    throw new Error(`${meta.name} can't be connected here.`);
  }

  async disconnect(id: string): Promise<void> {
    const meta = this.#meta(id);
    if (id === "vercel" || id === "cloudflare") {
      if (this.#o.services.connected(id)) await this.#o.services.disconnect(id);
    }
    await this.#o.keys.remove(`host-${id}`);
    this.#o.store.saveSetting(`host:${id}`, false);
    this.#status.delete(id);
    this.#o.store.log("service", `Disconnected ${meta.name}`);
    this.#o.changed();
  }

  async #sitesOf(meta: Meta): Promise<Omit<HostSite, "provider" | "providerName">[]> {
    const id = meta.id;
    if (id === "vercel") {
      return (await this.#o.services.vercel().projects()).map((p) => ({ id: p.id, name: p.name, url: p.live, updatedAt: p.updatedAt || null, kind: "Project", deploy: "upload" as const }));
    }
    if (id === "cloudflare") {
      const api = new Cloudflare((await this.#credential(id)).secret, this.#o.addresses?.cloudflare);
      const apps = await Promise.all((await api.accounts()).map((account) => api.apps(account.id)));
      return apps.flat().map((a) => ({ id: `${a.kind}:${a.name}`, name: a.name, url: a.url && `https://${a.url}`, updatedAt: a.updatedAt, kind: a.kind, deploy: null }));
    }
    if (id === "firebase") {
      const { result } = z.object({ result: z.array(z.object({ projectId: z.string(), displayName: z.string().nullish() })) }).parse(JSON.parse(await run("firebase", ["projects:list", "--json"])));
      return result.map((p) => ({ id: p.projectId, name: p.displayName ?? p.projectId, url: `https://${p.projectId}.web.app`, updatedAt: null, kind: "Project", deploy: null }));
    }
    if (id === "surge") {
      const lines = (await run("surge", ["list"])).replace(/\u001b\[[0-9;]*m/g, "").split("\n");
      const names = lines.flatMap((line) => /(?:^|\s)((?:[a-z0-9-]+\.)+[a-z]{2,})(?:\s|$)/i.exec(line)?.[1] ?? []).filter((name) => !name.includes("@"));
      return [...new Set(names)].map((name) => ({ id: name, name, url: `https://${name}`, updatedAt: null, kind: "Site", deploy: null }));
    }
    const make = SITES[id];
    if (!make) return [];
    return make(await this.#credential(id)).sites();
  }

  /** Sites, apps and projects on every connected provider. One that fails doesn't hide the rest. */
  async sites(): Promise<{ sites: HostSite[]; errors: Failure[] }> {
    const errors: Failure[] = [];
    const found = await Promise.all(CATALOG.filter((meta) => meta.sites && this.#via(meta.id)).map(async (meta) => {
      try {
        return (await withTimeout(this.#sitesOf(meta), meta.name)).map((site): HostSite => ({ ...site, provider: meta.id, providerName: meta.name }));
      } catch (error) {
        errors.push({ provider: meta.id, message: messageOf(error) });
        return [];
      }
    }));
    return { sites: found.flat(), errors };
  }

  async #zonesOf(meta: Meta, fresh: boolean): Promise<HostZone[]> {
    const draft = (zoneId: string) => this.#o.dns.draft(zoneId).length;
    if (meta.id === "cloudflare") {
      if (!this.#o.services.connected("cloudflare")) return [];
      return (await this.#o.services.zones(fresh)).map((z) => ({
        provider: "cloudflare", providerName: meta.name, id: z.id, name: z.name, status: z.status, account: z.account, draft: draft(z.id), changes: "atomic", proxy: true,
      }));
    }
    const make = DNS[meta.id];
    if (!make) return [];
    return (await make(await this.#credential(meta.id)).zones()).map((z) => ({
      provider: meta.id, providerName: meta.name, id: `${meta.id}:${z.id}`, name: z.name, status: z.status, account: z.account, draft: draft(`${meta.id}:${z.id}`), changes: "steps", proxy: false,
    }));
  }

  /** Every zone on every connected DNS provider. */
  async zones(fresh = false): Promise<{ zones: HostZone[]; errors: Failure[] }> {
    const errors: Failure[] = [];
    const found = await Promise.all(CATALOG.filter((meta) => meta.dns && this.#via(meta.id)).map(async (meta) => {
      try {
        return await withTimeout(this.#zonesOf(meta, fresh), meta.name);
      } catch (error) {
        errors.push({ provider: meta.id, message: messageOf(error) });
        return [];
      }
    }));
    return { zones: found.flat().sort((a, b) => a.name.localeCompare(b.name)), errors };
  }

  async zone(zoneId: string): Promise<HostZone> {
    const prefix = zoneId.split(":")[0] ?? "";
    const meta = zoneId.includes(":") ? this.#meta(prefix) : this.#meta("cloudflare");
    const found = (await this.#zonesOf(meta, false)).find(({ id }) => id === zoneId);
    if (!found) throw new Error("That domain isn't on a connected account any more. Refresh and try again.");
    return found;
  }

  /** The adapter for a zone id such as `porkbun:example.com`. Cloudflare zone ids have no prefix. */
  #dnsFor(zoneId: string): DnsApi | null {
    const id = zoneId.split(":")[0] ?? "";
    if (!zoneId.includes(":") || !DNS[id]) return null;
    const native = (zone: { id: string; name: string }) => ({ id: zone.id.slice(id.length + 1), name: zone.name });
    const real = async () => (DNS[id] as NonNullable<(typeof DNS)[string]>)(await this.#credential(id));
    return {
      changes: "steps",
      zones: async () => (await real()).zones(),
      records: async (zone) => (await real()).records(native(zone)),
      add: async (zone, fields) => (await real()).add(native(zone), fields),
      edit: async (zone, record, fields) => (await real()).edit(native(zone), record, fields),
      remove: async (zone, record) => (await real()).remove(native(zone), record),
    };
  }

  async records(zoneId: string) {
    const zone = await this.zone(zoneId);
    const api = this.#dnsFor(zoneId);
    const records = api ? await api.records(zone) : await this.#o.services.cloudflare().records(zoneId);
    return { zone, records, draft: this.#o.dns.draft(zoneId), applied: this.#o.dns.applied().filter((applied) => applied.zoneId === zoneId).slice(0, 20) };
  }
}

const method = <S extends z.ZodType, R>(input: S, run: (input: z.infer<S>) => R | Promise<R>) => ({ input, run });
const none = z.object({});

const made = new WeakMap<App, Hosts>();
/** The app's one `Hosts`, built on first use so an app without services (as in some tests) still starts. */
export function hostsOf(app: App): Hosts {
  let found = made.get(app);
  if (!found) {
    found = new Hosts({ store: app.store, keys: app.services.keys, services: app.services, dns: app.dns, changed: () => app.broadcast({ type: "changed", what: "hosts" }) });
    made.set(app, found);
  }
  return found;
}

export function hostsMethods(app: App) {
  const get = () => hostsOf(app);
  const hosts = {
    list: () => get().list(), connect: (i: string, t?: string) => get().connect(i, t), disconnect: (i: string) => get().disconnect(i),
    sites: () => get().sites(), zones: (f: boolean) => get().zones(f), records: (z: string) => get().records(z), zone: (z: string) => get().zone(z),
  };
  const id = z.object({ id: z.string() });
  return {
    hosts: method(none, () => hosts.list()),
    connectHost: method(z.object({ id: z.string(), token: z.string().trim().optional() }), ({ id: one, token }) => hosts.connect(one, token)),
    disconnectHost: method(id, ({ id: one }) => hosts.disconnect(one)),
    hostSites: method(none, () => hosts.sites()),
    hostZones: method(z.object({ fresh: z.boolean().optional() }), ({ fresh }) => hosts.zones(fresh ?? false)),
    hostRecords: method(z.object({ zoneId: z.string() }), ({ zoneId }) => hosts.records(zoneId)),
    draftHostDns: method(z.object({ zoneId: z.string(), changes: z.array(ChangeInput).min(1) }), async ({ zoneId, changes }) => app.dns.add(await hosts.zone(zoneId), changes, null)),
    applyHostDns: method(z.object({ zoneId: z.string(), reviewed: z.array(z.string()).min(1) }), async ({ zoneId, reviewed }) => app.dns.apply(await hosts.zone(zoneId), reviewed)),
  };
}
