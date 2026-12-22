import { randomUUID } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";
import { z } from "zod";
import type { DnsApplied, DnsChange, DnsFields, DnsRecord } from "../shared/types.ts";
import type { Batch, Cloudflare } from "./cloudflare.ts";
import { clashes } from "./hosts/kit.ts";
import { PartialChange, type DnsApi } from "./hosts/types.ts";
import type { Store } from "./store.ts";

/** The types that are one line of text. Others can be deleted and restored, but not written here. */
export const EDITABLE = ["A", "AAAA", "CNAME", "TXT", "MX", "NS"] as const;

export const FieldsInput = z.object({
  type: z.enum(EDITABLE),
  name: z.string().trim().min(1).max(255),
  content: z.string().trim().min(1).max(4096),
  ttl: z.int().refine((ttl) => ttl === 1 || (ttl >= 60 && ttl <= 86_400), "TTL must be 1 for automatic, or 60 to 86400 seconds").default(1),
  proxied: z.boolean().default(false),
  priority: z.int().min(0).max(65_535).optional(),
  comment: z.string().max(100).optional(),
});

export const ChangeInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("add"), fields: FieldsInput }),
  z.object({ kind: z.literal("edit"), recordId: z.string(), fields: FieldsInput }),
  z.object({ kind: z.literal("delete"), recordId: z.string() }),
]);
export type ChangeInput = z.infer<typeof ChangeInput>;

const HOST = /^(?=.{1,253}\.?$)([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)*[a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.?$/i;
const COMPARED = ["type", "name", "content", "ttl", "proxied", "priority", "comment"] as const;

/** Turns what someone typed into the full form Cloudflare uses, or explains what's wrong with it. */
export function tidy(input: z.infer<typeof FieldsInput>, zone: string): DnsFields {
  const typed = input.name.toLowerCase().replace(/\.$/, "");
  const name = typed === "@" || typed === zone ? zone : typed.endsWith(`.${zone}`) ? typed : `${typed}.${zone}`;
  if (!HOST.test(name.replace(/^\*\./, ""))) throw new Error(`${input.name} isn't a valid name.`);
  const { type, content, ttl, priority, comment } = input;
  if (type === "A" && !isIPv4(content)) throw new Error(`An A record needs an IPv4 address, and ${content} isn't one.`);
  if (type === "AAAA" && !isIPv6(content)) throw new Error(`An AAAA record needs an IPv6 address, and ${content} isn't one.`);
  if (["CNAME", "MX", "NS"].includes(type) && !HOST.test(content)) throw new Error(`${type} needs a host name such as mail.example.com.`);
  if (type === "MX" && priority === undefined) throw new Error("An MX record needs a priority, such as 10.");
  const canProxy = ["A", "AAAA", "CNAME"].includes(type);
  if (input.proxied && !canProxy) throw new Error(`Cloudflare can't proxy ${type} records.`);
  return {
    type, name, content, ttl: input.proxied ? 1 : ttl, proxied: input.proxied,
    ...(type === "MX" && priority !== undefined ? { priority } : {}), ...(comment ? { comment } : {}),
  };
}

const isMail = ({ type, name, content }: DnsFields) =>
  type === "MX" || /^(_dmarc|.*\._domainkey)\./i.test(name) || (type === "TXT" && /v=spf1|v=DKIM1|v=DMARC1/i.test(content));

/** What could go wrong, in plain words. */
export function risks(change: Omit<DnsChange, "id" | "by" | "risks">, zone: string): string[] {
  const { kind, before, after } = change as { kind: string; before?: DnsRecord; after?: DnsFields };
  const found: string[] = [];
  const touched = [before, after].filter((fields) => fields !== undefined);
  if (touched.some(isMail)) found.push("Email for this domain could stop arriving, or start landing in spam.");
  if (touched.some(({ type }) => type === "NS")) found.push("This hands control of the name to other servers. A mistake can take everything under it offline.");
  if (touched.some(({ type, name }) => name === zone && ["A", "AAAA", "CNAME"].includes(type))) found.push(`This affects ${zone} itself, usually the main website.`);
  if (kind === "delete" && found.length === 0) found.push("Anything using this name will stop working.");
  if (before?.proxied && after?.proxied === false) found.push("Turning off the proxy shows the server's real address and removes Cloudflare's protection.");
  if (after?.proxied && /vercel(-dns)?\.(com|app)$/i.test(after.content.replace(/\.$/, ""))) found.push("Vercel advises against putting Cloudflare's proxy in front of it.");
  return found;
}

export const describe = (change: DnsChange): string => {
  const line = ({ type, name, content }: DnsFields) => `${type} ${name} ${content}`;
  if (change.kind === "add") return `Add ${line(change.after)}`;
  if (change.kind === "delete") return `Delete ${line(change.before)}`;
  return `Change ${line(change.before)} to ${line(change.after)}`;
};

/** Cloudflare saves a batch whole or not at all. */
function atomic(api: Cloudflare): DnsApi & { batch: Cloudflare["batch"] } {
  const gone = () => new Error("Cloudflare changes go through one batch.");
  return {
    changes: "atomic",
    batch: (zoneId, batch) => api.batch(zoneId, batch),
    zones: async () => (await api.zones()).map(({ id, name, status, account }) => ({ id, name, status, account })),
    records: (zone) => api.records(zone.id),
    add: () => Promise.reject(gone()), edit: () => Promise.reject(gone()), remove: () => Promise.reject(gone()),
  };
}

const lineOf = (change: DnsChange) => describe(change);

/** DNS changes are collected as a draft. Only a person can apply one. */
export class Dns {
  readonly #store: Store;
  readonly #api: () => Cloudflare;
  readonly #changed: () => void;
  #route: (zoneId: string) => DnsApi | null = () => null;

  /** Other providers' zones are found here. Anything not claimed is a Cloudflare zone. */
  route(find: (zoneId: string) => DnsApi | null): void {
    this.#route = find;
  }

  #backend(zoneId: string): DnsApi & { batch?: Cloudflare["batch"] } {
    return this.#route(zoneId) ?? atomic(this.#api());
  }

  constructor(store: Store, api: () => Cloudflare, changed: () => void) {
    this.#store = store;
    this.#api = api;
    this.#changed = changed;
  }

  draft(zoneId: string): DnsChange[] {
    return this.#store.setting<DnsChange[]>(`dns-draft:${zoneId}`, []);
  }

  #save(zoneId: string, draft: DnsChange[]): void {
    this.#store.saveSetting(`dns-draft:${zoneId}`, draft);
    this.#changed();
  }

  /** `by` names the agent that asked, or is null for the user. */
  async add(zone: { id: string; name: string }, inputs: ChangeInput[], by: string | null): Promise<DnsChange[]> {
    const records = await this.#backend(zone.id).records(zone);
    const draft = this.draft(zone.id);
    for (const input of inputs) {
      const before = input.kind === "add" ? undefined : records.find(({ id }) => id === input.recordId);
      if (input.kind !== "add" && !before) throw new Error("That record isn't there any more. Refresh and try again.");
      if (before && input.kind === "edit" && !(EDITABLE as readonly string[]).includes(before.type)) {
        throw new Error(`${before.type} records can be deleted here, but need the provider's own dashboard to edit.`);
      }
      const body = input.kind === "add" ? { kind: input.kind, after: tidy(input.fields, zone.name) }
        : input.kind === "edit" ? { kind: input.kind, before: before as DnsRecord, after: tidy(input.fields, zone.name) }
        : { kind: input.kind, before: before as DnsRecord };
      const change = { ...body, id: randomUUID(), by, risks: risks(body, zone.name) } as DnsChange;
      // A second change to the same record replaces the first.
      const earlier = before ? draft.findIndex((other) => other.kind !== "add" && other.before.id === before.id) : -1;
      if (earlier === -1) draft.push(change);
      else draft[earlier] = change;
    }
    this.#refuseClashes(draft, records);
    this.#save(zone.id, draft);
    return draft;
  }

  #refuseClashes(draft: DnsChange[], records: DnsRecord[]): void {
    const touched = new Set(draft.flatMap((change) => (change.kind === "add" ? [] : [change.before.id])));
    const after: DnsFields[] = [
      ...records.filter(({ id }) => !touched.has(id)),
      ...draft.flatMap((change) => (change.kind === "delete" ? [] : [change.after])),
    ];
    for (const { name } of after.filter(({ type }) => type === "CNAME")) {
      if (after.filter((other) => other.name === name && ["A", "AAAA", "CNAME"].includes(other.type)).length > 1) {
        throw new Error(`${name} would have a CNAME and another address. Delete or change the existing record first.`);
      }
    }
  }

  discard(zoneId: string, changeId?: string): void {
    this.#save(zoneId, changeId === undefined ? [] : this.draft(zoneId).filter(({ id }) => id !== changeId));
  }

  /**
   * Applies exactly the changes the user reviewed. Anything an agent drafted
   * since stays in the draft, and a record changed elsewhere stops it all.
   */
  async apply(zone: { id: string; name: string }, reviewed: string[]): Promise<DnsApplied> {
    // One at a time per zone, so two applies can't both act on the same draft.
    const run = (this.#locks.get(zone.id) ?? Promise.resolve()).catch(() => {}).then(() => this.#apply(zone, reviewed));
    this.#locks.set(zone.id, run);
    try {
      return await run;
    } finally {
      if (this.#locks.get(zone.id) === run) this.#locks.delete(zone.id);
    }
  }

  readonly #locks = new Map<string, Promise<unknown>>();

  async #apply(zone: { id: string; name: string }, reviewed: string[]): Promise<DnsApplied> {
    const draft = this.draft(zone.id);
    const changes = draft.filter(({ id }) => reviewed.includes(id));
    if (changes.length === 0 || changes.length !== reviewed.length) throw new Error("The draft changed since you reviewed it. Look through it again.");
    const backend = this.#backend(zone.id);
    const current = new Map((await backend.records(zone)).map((record) => [record.id, record]));
    for (const change of changes) {
      if (change.kind === "add") continue;
      const { before } = change;
      const now = current.get(before.id);
      if (!now || COMPARED.some((field) => (now[field] ?? null) !== (before[field] ?? null))) {
        throw new Error(`${before.type} ${before.name} was changed somewhere else since this was drafted. Nothing was applied. Remove that change and draft it again.`);
      }
    }
    const recorded: DnsChange[] = [];
    let failure: { change: DnsChange; message: string } | null = null;
    /** Draft entries to rewrite, because a failure left things different from what was reviewed. */
    const instead = new Map<string, DnsChange>();
    if (backend.changes === "atomic" && backend.batch) {
      const batch: Required<Batch> = { deletes: [], patches: [], posts: [] };
      for (const change of changes) {
        if (change.kind === "add") batch.posts.push(change.after);
        else if (change.kind === "delete") batch.deletes.push({ id: change.before.id });
        else batch.patches.push({ id: change.before.id, ...change.after, comment: change.after.comment ?? "" });
      }
      const { added } = await backend.batch(zone.id, batch);
      // Undo needs the ids Cloudflare gave the new records.
      let next = 0;
      recorded.push(...changes.map((change) => (change.kind === "add" ? { ...change, addedId: added[next++]?.id } : change)));
    } else {
      // One at a time, adding before removing so a name is never left empty. A removal goes first only when
      // something else can't be added until it's gone. The first failure stops everything after it.
      const blocks = (change: DnsChange) => change.kind === "delete"
        && changes.some((other) => other.kind !== "delete" && clashes(change.before, other.after));
      const order = (change: DnsChange) => (blocks(change) ? 0 : { edit: 1, add: 2, delete: 3 }[change.kind]);
      for (const change of [...changes].sort((a, b) => order(a) - order(b))) {
        try {
          if (change.kind === "delete") {
            await backend.remove(zone, change.before);
            recorded.push(change);
          } else if (change.kind === "edit") recorded.push({ ...change, afterId: (await backend.edit(zone, change.before, change.after)).id } as DnsChange);
          else recorded.push({ ...change, addedId: (await backend.add(zone, change.after)).id } as DnsChange);
        } catch (error) {
          failure = { change, message: error instanceof Error ? error.message : String(error) };
          if (change.kind === "edit" && error instanceof PartialChange) this.#settle(zone, change, error, recorded, instead);
          else if (change.kind !== "delete") failure.message += await this.#putBack(backend, zone, change.after, recorded, instead);
          break;
        }
      }
    }
    const applied: DnsApplied = { id: randomUUID(), zoneId: zone.id, zoneName: zone.name, at: new Date().toISOString(), changes: recorded };
    if (recorded.length > 0) {
      this.#store.saveSetting("dns-applied", [applied, ...this.applied()].slice(0, 200));
      this.#store.log("dns", `Changed DNS for ${zone.name}`, recorded.map(lineOf).join("\n"));
    }
    const doneIds = new Set(recorded.map(({ id }) => id));
    this.#save(zone.id, this.draft(zone.id)
      .filter(({ id }) => !(reviewed.includes(id) && (failure === null || doneIds.has(id))))
      .map((change) => instead.get(change.id) ?? change));
    if (failure) {
      const left = changes.filter(({ id }) => !doneIds.has(id)).map((change) => instead.get(change.id) ?? change);
      // A record that was deleted along the way means something did happen, even with nothing in the history.
      const nothing = /deleted/.test(failure.message) ? "" : "Nothing was applied.";
      const happened = recorded.length === 0 ? nothing : `Applied before it: ${recorded.map(lineOf).join("; ")}.`;
      throw new Error([`Stopped at "${describe(failure.change)}": ${failure.message}`, happened, `Not applied, still in the draft: ${left.map(lineOf).join("; ")}.`].filter(Boolean).join(" "));
    }
    return applied;
  }

  /** Records where a half-finished edit really ended up, and what's left to do about it. */
  #settle(zone: { name: string }, change: DnsChange & { kind: "edit" }, partial: PartialChange, recorded: DnsChange[], instead: Map<string, DnsChange>): void {
    const { id, by, before, after } = change;
    const remake = (body: Omit<DnsChange, "id" | "by" | "risks">) => ({ ...body, id, by, risks: risks(body, zone.name) }) as DnsChange;
    if (partial.state === "restored") instead.set(id, remake({ kind: "edit", before: partial.record ?? before, after } as DnsChange));
    else if (partial.state === "gone") {
      recorded.push({ ...remake({ kind: "delete", before } as DnsChange), id: randomUUID() });
      instead.set(id, remake({ kind: "add", after } as DnsChange));
    } else {
      recorded.push(Object.assign(remake({ kind: "add", after } as DnsChange), { id: randomUUID(), addedId: partial.record?.id }));
      instead.set(id, remake({ kind: "delete", before } as DnsChange));
    }
  }

  /** When an addition fails, puts back what was just removed to make way for it. Returns what to tell the person. */
  async #putBack(backend: DnsApi, zone: { id: string; name: string }, wanted: DnsFields, recorded: DnsChange[], instead: Map<string, DnsChange>): Promise<string> {
    let said = "";
    for (const change of [...recorded]) {
      if (change.kind !== "delete" || !clashes(change.before, wanted)) continue;
      const line = `${change.before.type} ${change.before.name} ${change.before.content}`;
      const back = await backend.add(zone, change.before).catch(() => null);
      if (!back) {
        said += ` ${line} was deleted and couldn't be put back.`;
        continue;
      }
      recorded.splice(recorded.indexOf(change), 1);
      instead.set(change.id, { ...change, before: back });
      said += ` ${line} was deleted and then put back.`;
    }
    return said;
  }

  applied(): DnsApplied[] {
    return this.#store.setting<DnsApplied[]>("dns-applied", []);
  }

  /** Drafts the reverse of an earlier change, for the user to review like any other. */
  async draftUndo(appliedId: string): Promise<{ zoneId: string; missing: string[] }> {
    const applied = this.applied().find(({ id }) => id === appliedId);
    if (!applied) throw new Error("That change isn't in the history any more.");
    const { zoneId, zoneName, changes } = applied;
    const records = await this.#backend(zoneId).records({ id: zoneId, name: zoneName });
    const draft = this.draft(zoneId);
    const missing: string[] = [];
    for (const change of changes) {
      const made = change as { addedId?: string; afterId?: string };
      const id = change.kind === "add" ? made.addedId : change.kind === "edit" ? made.afterId ?? change.before.id : change.before.id;
      const now = records.find((record) => record.id === id);
      let body: Omit<DnsChange, "id" | "by" | "risks">;
      if (change.kind === "delete") {
        const { id: _id, proxiable: _proxiable, ...after } = change.before;
        body = { kind: "add", after } as typeof body;
      } else if (!now) {
        missing.push(`${change.after.type} ${change.after.name}`);
        continue;
      } else if (change.kind === "add") body = { kind: "delete", before: now } as typeof body;
      else {
        const { id: _id, proxiable: _proxiable, data: _data, ...after } = change.before;
        body = { kind: "edit", before: now, after } as typeof body;
      }
      if (now && draft.some((other) => other.kind !== "add" && other.before.id === now.id)) continue;
      draft.push({ ...body, id: randomUUID(), by: "Undo", risks: risks(body, zoneName) } as DnsChange);
    }
    this.#save(zoneId, draft);
    return { zoneId, missing };
  }
}
