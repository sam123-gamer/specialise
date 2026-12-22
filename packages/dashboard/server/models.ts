import {
  CATALOG, CLAUDE, connect, listModels, looksLikeKey, needsKey, Ollama, saveSettings, settingsFor, tryConnection,
  type CatalogEntry, type Credentials, type KeyStore, type ModelInfo, type Settings,
} from "@specialise/engine";
import type { ProviderInfo } from "../shared/types.ts";
import type { ModelChoice } from "./agents/engine.ts";
import { vetAddress } from "./connectors.ts";
import type { Store } from "./store.ts";

interface Custom { id: string; name: string; baseURL: string }

/** The models our engine can use. Connections are shared with the terminal app. */
export class Models {
  readonly #store: Store;
  readonly #keys: KeyStore;
  readonly settings: Settings;
  readonly #settingsPath: string;
  readonly #lists = new Map<string, { at: number; models: ModelInfo[] }>();
  /** Providers connected with a key nothing could check yet. */
  readonly #unchecked = new Set<string>();

  constructor(options: { store: Store; keys: KeyStore; settings: Settings; settingsPath: string }) {
    this.#store = options.store;
    this.#keys = options.keys;
    this.settings = options.settings;
    this.#settingsPath = options.settingsPath;
  }

  #entries(): CatalogEntry[] {
    const custom = this.#store.setting<Custom[]>("custom-providers", []).map(({ id, name, baseURL }): CatalogEntry => ({
      // Nothing is known about how it checks keys, so it's never said to have checked one.
      id, name, baseURL, access: "paid", keyEnv: "", docs: baseURL, kind: "openai", note: baseURL, keyCheck: "first-task",
    }));
    return [CLAUDE, ...custom, ...CATALOG];
  }

  #entry(id: string): CatalogEntry {
    const entry = this.#entries().find((candidate) => candidate.id === id);
    if (!entry) throw new Error("That provider was removed. Choose another model.");
    return entry;
  }

  name(id: string): string {
    return this.#entries().find((entry) => entry.id === id)?.name ?? id;
  }

  list(): ProviderInfo[] {
    return this.#entries().map((entry) => {
      const { id, name, access, kind, docs, note } = entry;
      const custom = id.startsWith("custom-");
      const saved = this.settings.connected.includes(id);
      const unchecked = custom ? undefined : entry.keyCheck === "first-task" && needsKey(entry)
        ? `${name} doesn't check keys until they're used, so yours is checked on your first task.`
        : this.#unchecked.has(id) ? `${name} couldn't check your key just now, so it's checked on your first task.` : undefined;
      const said = [note, unchecked].filter(Boolean).join(" ");
      return {
        id, name, access, kind, docs, settings: settingsFor(entry), needsKey: needsKey(entry) && !custom, custom,
        connected: saved ? needsKey(entry) ? "key" : "ready" : entry.keyEnv !== "" && process.env[entry.keyEnv] ? "environment" : null,
        ...(said === "" ? {} : { note: said }),
      };
    });
  }

  async #credentials(entry: CatalogEntry): Promise<Credentials> {
    const settings = Object.fromEntries(settingsFor(entry).flatMap((name) => {
      const value = this.settings.values[name] ?? process.env[name];
      return value ? [[name, value]] : [];
    }));
    const key = (this.settings.connected.includes(entry.id) ? await this.#keys.get(entry.id) : undefined)
      ?? ((entry.keyEnv && process.env[entry.keyEnv]) || undefined);
    return { settings, ...(key === undefined ? {} : { key }) };
  }

  /** Tries the connection before saving anything, so a mistyped key never replaces a working one. */
  async connect(id: string, input: { key?: string; settings?: Record<string, string> }): Promise<ModelInfo[]> {
    const entry = this.#entry(id);
    const current = await this.#credentials(entry);
    const key = input.key ?? current.key;
    if (input.key !== undefined && !looksLikeKey(input.key)) throw new Error("That doesn't look like a key. Copy it again, without spaces.");
    if (needsKey(entry) && key === undefined && !id.startsWith("custom-")) throw new Error(`${entry.name} needs a key.`);
    const settings = { ...current.settings, ...input.settings };
    for (const value of Object.values(settings)) if (!/^[\w.-]+$/.test(value)) throw new Error("An account ID has only letters, numbers, dots and dashes.");
    if (entry.kind === "ollama") await new Ollama().start();
    const { models, keyChecked } = await tryConnection(entry, { settings, ...(key === undefined ? {} : { key }) });
    if (input.key !== undefined) await this.#keys.set(id, input.key);
    const unchecked = key !== undefined && !keyChecked;
    if (unchecked) this.#unchecked.add(id);
    else this.#unchecked.delete(id);
    Object.assign(this.settings.values, input.settings);
    if (!this.settings.connected.includes(id)) this.settings.connected.push(id);
    await this.save();
    this.#lists.set(id, { at: Date.now(), models });
    this.#store.log("provider", unchecked ? `Connected ${entry.name}. Its key is checked on the first task` : `Connected ${entry.name}`);
    return models;
  }

  async disconnect(id: string): Promise<void> {
    const name = this.name(id);
    await this.#keys.remove(id);
    this.settings.connected = this.settings.connected.filter((other) => other !== id);
    if (this.settings.provider === id) {
      delete this.settings.provider;
      delete this.settings.model;
    }
    this.#store.saveSetting("custom-providers", this.#store.setting<Custom[]>("custom-providers", []).filter((custom) => custom.id !== id));
    this.#lists.delete(id);
    this.#unchecked.delete(id);
    await this.save();
    this.#store.log("provider", `Disconnected ${name}`);
  }

  async addCustom(name: string, baseURL: string, key?: string, allowLocal = false): Promise<{ id: string; models: ModelInfo[] }> {
    const all = this.#store.setting<Custom[]>("custom-providers", []);
    const id = `custom-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30)}`;
    if (all.some((custom) => custom.id === id)) throw new Error("You already have a provider with that name.");
    this.#store.saveSetting("custom-providers", [...all, { id, name, baseURL: (await vetAddress(baseURL, allowLocal)).replace(/\/+$/, "") }]);
    try {
      return { id, models: await this.connect(id, key === undefined ? {} : { key }) };
    } catch (error) {
      this.#store.saveSetting("custom-providers", all);
      throw error;
    }
  }

  async models(id: string): Promise<ModelInfo[]> {
    const known = this.#lists.get(id);
    if (known && Date.now() - known.at < 5 * 60_000) return known.models;
    const entry = this.#entry(id);
    const models = await listModels(entry, await this.#credentials(entry));
    this.#lists.set(id, { at: Date.now(), models });
    return models;
  }

  forgetList(id: string): void {
    this.#lists.delete(id);
  }

  async choice(providerId: string, model: string): Promise<ModelChoice> {
    const entry = this.#entry(providerId);
    const credentials = await this.#credentials(entry);
    if (needsKey(entry) && credentials.key === undefined && !providerId.startsWith("custom-")) throw new Error(`${entry.name} isn't connected. Connect it, or choose another model.`);
    const context = (await this.models(providerId).catch(() => [])).find(({ id }) => id === model)?.context;
    Object.assign(this.settings, { provider: providerId, model });
    await this.save();
    return { provider: connect(entry, credentials), model, ...(context === undefined ? {} : { context }) };
  }

  save(): Promise<void> {
    return saveSettings(this.#settingsPath, this.settings);
  }
}
