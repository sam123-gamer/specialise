import { setTimeout as sleep } from "node:timers/promises";
import { looksLikeKey, type KeyStore } from "@specialise/engine";
import type { Deployment, ServiceInfo } from "../shared/types.ts";
import { Cloudflare, type ZoneInfo } from "./cloudflare.ts";
import type { Dns } from "./dns.ts";
import type { Store } from "./store.ts";
import { Vercel } from "./vercel.ts";

type Id = ServiceInfo["id"];
const NAMES: Record<Id, string> = { vercel: "Vercel", cloudflare: "Cloudflare" };
const ENDED = ["READY", "ERROR", "CANCELED", "BLOCKED"];
const BUILD_MS = 20 * 60_000;

export interface ServiceAddresses { vercel?: string; cloudflare?: string }

/** Vercel and Cloudflare. Their tokens are read from the keychain here and go nowhere else. */
export class Services {
  readonly #store: Store;
  readonly #keys: KeyStore;
  readonly #addresses: ServiceAddresses;
  readonly #changed: (what: "connections" | "deploys") => void;
  readonly #tokens = new Map<Id, string>();
  readonly #info = new Map<Id, ServiceInfo>();
  #zones: { at: number; zones: ZoneInfo[] } | null = null;

  constructor(options: { store: Store; keys: KeyStore; addresses?: ServiceAddresses; changed(what: "connections" | "deploys"): void }) {
    this.#store = options.store;
    this.#keys = options.keys;
    this.#addresses = options.addresses ?? {};
    this.#changed = options.changed;
  }

  /** Reads saved tokens and checks they still work. */
  async restore(): Promise<void> {
    await Promise.all((Object.keys(NAMES) as Id[]).map(async (id) => {
      if (!this.#store.setting(`service:${id}`, false)) return;
      const token = await this.#keys.get(`service-${id}`);
      if (token === undefined) return;
      this.#tokens.set(id, token);
      this.#info.set(id, { id, connected: true });
      await this.#check(id, token).then(
        (account) => this.#info.set(id, { id, connected: true, account }),
        (error: Error) => this.#info.set(id, { id, connected: true, problem: error.message }),
      );
      this.#changed("connections");
    }));
  }

  #check(id: Id, token: string): Promise<string> {
    if (id === "vercel") return new Vercel(token, null, this.#addresses.vercel).user();
    return new Cloudflare(token, this.#addresses.cloudflare).zones().then((zones) => {
      if (zones.length === 0) throw new Error("That token works but can't see any domains. Give it Zone Read and DNS Edit for the domains you want.");
      return zones.length === 1 ? zones[0]?.name ?? "" : `${zones.length} domains`;
    });
  }

  list(): ServiceInfo[] {
    return (Object.keys(NAMES) as Id[]).map((id) => this.#info.get(id) ?? { id, connected: false });
  }

  connected(id: Id): boolean {
    return this.#tokens.has(id);
  }

  async connect(id: Id, token: string): Promise<void> {
    if (!looksLikeKey(token)) throw new Error("That doesn't look like a token. Copy it again, without spaces.");
    const account = await this.#check(id, token);
    await this.#keys.set(`service-${id}`, token);
    this.#store.saveSetting(`service:${id}`, true);
    this.#tokens.set(id, token);
    this.#info.set(id, { id, connected: true, account });
    this.#zones = null;
    this.#store.log("service", `Connected ${NAMES[id]}`);
    this.#changed("connections");
  }

  async disconnect(id: Id): Promise<void> {
    await this.#keys.remove(`service-${id}`);
    this.#store.saveSetting(`service:${id}`, false);
    this.#tokens.delete(id);
    this.#info.delete(id);
    if (id === "cloudflare") this.#zones = null;
    this.#store.log("service", `Disconnected ${NAMES[id]}`);
    this.#changed("connections");
  }

  #token(id: Id): string {
    const token = this.#tokens.get(id);
    if (token === undefined) throw new Error(`${NAMES[id]} isn't connected. Connect it from Connections.`);
    return token;
  }

  /** For the other providers' adapters, which are built here but kept in `hosts`. */
  get keys(): KeyStore {
    return this.#keys;
  }

  get addresses(): ServiceAddresses {
    return this.#addresses;
  }

  /** A saved token, or null. It goes only to the adapter for that provider. */
  tokenOf(id: Id): string | null {
    return this.#tokens.get(id) ?? null;
  }

  cloudflare(): Cloudflare {
    return new Cloudflare(this.#token("cloudflare"), this.#addresses.cloudflare);
  }

  vercel(): Vercel {
    return new Vercel(this.#token("vercel"), this.team(), this.#addresses.vercel);
  }

  team(): string | null {
    return this.#store.setting<string | null>("vercel-team", null);
  }

  async zones(fresh = false): Promise<ZoneInfo[]> {
    if (fresh || !this.#zones || Date.now() - this.#zones.at > 60_000) this.#zones = { at: Date.now(), zones: await this.cloudflare().zones() };
    return this.#zones.zones;
  }

  /** The zone a name belongs to: the longest one it ends with. */
  async zoneFor(name: string): Promise<ZoneInfo> {
    const host = name.trim().toLowerCase().replace(/\.$/, "");
    const zone = (await this.zones()).filter(({ name: zoneName }) => host === zoneName || host.endsWith(`.${zoneName}`))
      .sort((a, b) => b.name.length - a.name.length)[0];
    if (!zone) throw new Error(`${name} isn't on the Cloudflare account you connected.`);
    return zone;
  }

  async deploy({ folder, project, production, wait, chatId = null, onStep }: {
    folder: string; project: string; production: boolean; wait?: AbortSignal; chatId?: string | null; onStep?(text: string): void;
  }): Promise<{ deployment: Deployment; left: string[]; logs: string[] }> {
    const api = this.vercel();
    const { left, ...started } = await api.deploy({ folder, project, production, ...(onStep ? { onStep } : {}) });
    this.#store.log("deploy", `Deployed ${project} to ${production ? "production" : "a preview"}`, started.url ?? "", chatId);
    this.#changed("deploys");
    let deployment: Deployment = started;
    if (wait) {
      const signal = AbortSignal.any([wait, AbortSignal.timeout(BUILD_MS)]);
      while (!ENDED.includes(deployment.state)) {
        await sleep(3000, undefined, { signal });
        deployment = await api.deployment(deployment.id);
      }
      this.#changed("deploys");
    }
    const logs = wait && deployment.state !== "READY" ? await api.logs(deployment.id).catch(() => []) : [];
    return { deployment, left, logs };
  }

  /**
   * Adds a domain to a Vercel project and drafts the DNS records it needs. The
   * records are only drafted, so nothing goes live until the user applies them.
   */
  async setUpDomain(project: string, name: string, dns: Dns): Promise<{ zoneId: string | null; needed: { type: string; name: string; content: string }[]; ready: boolean }> {
    const host = name.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[/.]+$/, "");
    const api = this.vercel();
    const domain = await api.addDomain(project, host);
    const config = await api.domainConfig(host);
    const zone = this.connected("cloudflare") ? await this.zoneFor(host).catch(() => null) : null;
    const apex = zone ? host === zone.name : host.split(".").length === 2;
    const best = <T extends { rank: number }>(list: T[] | null | undefined) => [...(list ?? [])].sort((a, b) => a.rank - b.rank)[0];
    const address = best(config.recommendedIPv4)?.value[0];
    const alias = best(config.recommendedCNAME)?.value.replace(/\.$/, "");
    const needed: { type: "A" | "CNAME" | "TXT"; name: string; content: string }[] = [];
    if (config.misconfigured) {
      if (apex && address) needed.push({ type: "A", name: host, content: address });
      else if (alias) needed.push({ type: "CNAME", name: host, content: alias });
      else throw new Error("Vercel didn't say which DNS record this domain needs. Check the domain in Vercel.");
    }
    for (const { type, domain: at, value } of domain.verification ?? []) {
      if (type === "TXT") needed.push({ type, name: at, content: value });
    }
    this.#store.log("deploy", `Added ${host} to ${project}`);
    if (needed.length === 0) return { zoneId: zone?.id ?? null, needed, ready: true };
    if (!zone) return { zoneId: null, needed, ready: false };

    const records = await this.cloudflare().records(zone.id);
    const missing = needed.filter((record) => !records.some((other) =>
      other.type === record.type && other.name === record.name && other.content.replace(/^"|"$/g, "") === record.content && !other.proxied));
    const changes = missing.flatMap((record) => {
      const fields = { ...record, ttl: 1, proxied: false };
      if (record.type === "TXT") return [{ kind: "add" as const, fields }];
      const old = records.filter((other) => other.name === record.name && ["A", "AAAA", "CNAME"].includes(other.type));
      const same = old.find(({ type }) => type === record.type);
      return [
        ...old.filter((other) => other !== same).map(({ id }) => ({ kind: "delete" as const, recordId: id })),
        same ? { kind: "edit" as const, recordId: same.id, fields } : { kind: "add" as const, fields },
      ];
    });
    if (changes.length > 0) await dns.add(zone, changes, "Domain setup");
    return { zoneId: zone.id, needed, ready: false };
  }
}
