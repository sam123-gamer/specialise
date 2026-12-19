import { randomUUID } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";
import { z } from "zod";
import type { DnsApplied, DnsChange, DnsFields, DnsRecord } from "../shared/types.ts";
import type { Batch, Cloudflare } from "./cloudflare.ts";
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

/** DNS changes are collected as a draft. Only a person can apply one. */
export class Dns {
  readonly #store: Store;
  readonly #api: () => Cloudflare;
  readonly #changed: () => void;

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
    const records = await this.#api().records(zone.id);
    const draft = this.draft(zone.id);
    for (const input of inputs) {
      const before = input.kind === "add" ? undefined : records.find(({ id }) => id === input.recordId);
      if (input.kind !== "add" && !before) throw new Error("That record isn't there any more. Refresh and try again.");
      if (before && input.kind === "edit" && !(EDITABLE as readonly string[]).includes(before.type)) {
        throw new Error(`${before.type} records can be deleted here, but need Cloudflare's own dashboard to edit.`);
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
    const draft = this.draft(zone.id);
    const changes = draft.filter(({ id }) => reviewed.includes(id));
    if (changes.length === 0 || changes.length !== reviewed.length) throw new Error("The draft changed since you reviewed it. Look through it again.");
    const current = new Map((await this.#api().records(zone.id)).map((record) => [record.id, record]));
    const batch: Required<Batch> = { deletes: [], patches: [], posts: [] };
    for (const change of changes) {
      if (change.kind === "add") {
        batch.posts.push(change.after);
        continue;
      }
      const { before } = change;
      const now = current.get(before.id);
      if (!now || COMPARED.some((field) => (now[field] ?? null) !== (before[field] ?? null))) {
        throw new Error(`${before.type} ${before.name} was changed somewhere else since this was drafted. Nothing was applied. Remove that change and draft it again.`);
      }
      if (change.kind === "delete") batch.deletes.push({ id: before.id });
      else batch.patches.push({ id: before.id, ...change.after, comment: change.after.comment ?? "" });
    }
    const { added } = await this.#api().batch(zone.id, batch);

    // Undo needs the ids Cloudflare gave the new records.
    let next = 0;
    const recorded = changes.map((change) => (change.kind === "add" ? { ...change, addedId: added[next++]?.id } : change));
    const applied: DnsApplied = { id: randomUUID(), zoneId: zone.id, zoneName: zone.name, at: new Date().toISOString(), changes: recorded };
    this.#store.saveSetting("dns-applied", [applied, ...this.applied()].slice(0, 200));
    this.#store.log("dns", `Changed DNS for ${zone.name}`, changes.map(describe).join("\n"));
    this.#save(zone.id, this.draft(zone.id).filter(({ id }) => !reviewed.includes(id)));
    return applied;
  }

  applied(): DnsApplied[] {
    return this.#store.setting<DnsApplied[]>("dns-applied", []);
  }

  /** Drafts the reverse of an earlier change, for the user to review like any other. */
  async draftUndo(appliedId: string): Promise<{ zoneId: string; missing: string[] }> {
    const applied = this.applied().find(({ id }) => id === appliedId);
    if (!applied) throw new Error("That change isn't in the history any more.");
    const { zoneId, zoneName, changes } = applied;
    const records = await this.#api().records(zoneId);
    const draft = this.draft(zoneId);
    const missing: string[] = [];
    for (const change of changes) {
      const id = change.kind === "add" ? (change as { addedId?: string }).addedId : change.before.id;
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
