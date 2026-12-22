import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import { commandEnvironment } from "@specialise/engine";
import { z } from "zod";
import { checkLimit } from "../rate-limit.ts";
import { PartialChange, type DnsApi } from "./types.ts";
import type { DnsFields, DnsRecord } from "../../shared/types.ts";

export interface Call {
  method?: string;
  headers?: Record<string, string>;
  json?: unknown;
  /** Query values to add. */
  query?: Record<string, string>;
}

/** One call to a provider's REST API. The answer is whatever JSON it sent, checked by the caller. */
export async function request(who: string, base: string, path: string, options: Call = {}): Promise<unknown> {
  const url = new URL(base.replace(/\/$/, "") + path);
  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);
  const response = await fetch(url, {
    method: options.method ?? "GET", redirect: "error", signal: AbortSignal.timeout(30_000),
    headers: { accept: "application/json", ...(options.json === undefined ? {} : { "content-type": "application/json" }), ...options.headers },
    ...(options.json === undefined ? {} : { body: JSON.stringify(options.json) }),
  }).catch((cause: unknown) => {
    throw new Error(`Couldn't reach ${who}. Check your connection.`, { cause });
  });
  checkLimit(who, response);
  const text = await response.text().catch((cause: unknown) => {
    throw new Error(`Couldn't reach ${who}. Check your connection.`, { cause });
  });
  let parsed: unknown = null;
  try {
    parsed = text === "" ? null : JSON.parse(text);
  } catch {
    if (response.ok) throw new Error(`${who} sent an answer in an unknown format.`);
  }
  if (response.ok) return parsed;
  if (response.status === 401) throw new Error(`${who} didn't accept that token.`);
  const why = z.object({ message: z.string().optional(), error: z.union([z.string(), z.object({ message: z.string() })]).optional(), detail: z.string().optional() }).safeParse(parsed).data;
  const said = why?.message ?? why?.detail ?? (typeof why?.error === "string" ? why.error : why?.error?.message);
  if (response.status === 403) throw new Error(`That token isn't allowed to do this${said ? `: ${said}` : "."}`);
  throw new Error(`${who}: ${said ?? `It answered ${response.status}.`}`);
}

/** Reads a list from an answer, or says the answer was unexpected. */
export function list(who: string, answer: unknown, key?: string): Record<string, unknown>[] {
  const value = key === undefined ? answer : (answer as Record<string, unknown> | null)?.[key];
  const parsed = z.array(z.record(z.string(), z.unknown())).safeParse(value ?? []);
  if (!parsed.success) throw new Error(`${who} sent an answer in an unknown format.`);
  return parsed.data;
}

export const str = (value: unknown): string => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");

/** The full path of a command on PATH, or null. Read each time, so a newly installed tool is found. */
export function onPath(command: string): string | null {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const path = join(dir, command);
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch { /* not here */ }
  }
  return null;
}

/** Runs a provider's own command and returns what it printed. Never through a shell. */
export function run(command: string, args: string[], ms = 20_000): Promise<string> {
  // Only the usual variables and where the tool keeps its own sign-in. No other keys.
  const env: Record<string, string> = { ...commandEnvironment() };
  for (const name of ["XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"]) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: ms, maxBuffer: 5_000_000, env, stdio: ["ignore", "pipe", "pipe"] } as object, (error, stdout) => {
      if (error) reject(new Error(`${command} ${args[0] ?? ""} didn't work. Sign in with it first.`, { cause: error }));
      else resolve(String(stdout));
    });
  });
}

/** What a CLI prints as its token: a bare line, or JSON with a token field. */
export function tokenFrom(output: string): string {
  const text = output.trim();
  try {
    const found = z.object({ token: z.string() }).safeParse(JSON.parse(text));
    if (found.success) return found.data.token;
  } catch { /* plain text */ }
  const line = text.split("\n").map((one) => one.trim()).filter(Boolean).at(-1) ?? "";
  if (!/^[\x21-\x7e]{8,4096}$/.test(line)) throw new Error("The command didn't print a token.");
  return line;
}

/** Names relative to a zone, as most DNS APIs want them. The apex is "@" or "". */
export const relative = (name: string, zone: string, apex = "@"): string => (name === zone ? apex : name.endsWith(`.${zone}`) ? name.slice(0, -zone.length - 1) : name);
export const absolute = (name: string, zone: string): string => (name === "" || name === "@" ? zone : name.endsWith(".") ? name.slice(0, -1) : name === zone || name.endsWith(`.${zone}`) ? name : `${name}.${zone}`);

/** Whether two records can't both exist, so one has to go before the other is added. */
export const clashes = (old: DnsFields, next: DnsFields): boolean =>
  old.name === next.name && (old.type === "CNAME" || next.type === "CNAME" || (old.type === next.type && old.content === next.content));

/**
 * Swaps one record for another where the provider has no single call for it. Adds first, so the name is never
 * left empty. Only when the two can't both exist does the old one go first, and it's put back if the add fails.
 */
export async function swap(old: DnsRecord, next: DnsFields, calls: { add(fields: DnsFields): Promise<DnsRecord>; remove(record: DnsRecord): Promise<void> }): Promise<DnsRecord> {
  let made: DnsRecord;
  try {
    made = await calls.add(next);
  } catch (error) {
    if (!clashes(old, next)) throw error;
    await calls.remove(old);
    try {
      return await calls.add(next);
    } catch (again) {
      const back = await calls.add(old).catch(() => null);
      throw new PartialChange(back ? "restored" : "gone", back, again);
    }
  }
  // A provider that updated the record in place hands back the same id.
  if (made.id !== old.id) await calls.remove(old).catch((error: unknown) => { throw new PartialChange("both", made, error); });
  return made;
}

/** Reads every page of a list. */
export async function paged(who: string, page: (number: number) => Promise<{ rows: Record<string, unknown>[]; more: boolean }>): Promise<Record<string, unknown>[]> {
  const all: Record<string, unknown>[] = [];
  for (let number = 1; number <= 500; number += 1) {
    const { rows, more } = await page(number);
    all.push(...rows);
    if (!more) return all;
  }
  // Writing from half a list could overwrite records, so give up instead.
  throw new Error(`${who} has more records than can be read here. Use its own dashboard.`);
}

/**
 * Most DNS APIs that hold records as sets (one name and type, many values) are changed by reading the
 * set, changing a value and writing it back. This does that on top of three small calls.
 */
export function bySets(sets: {
  read(zone: { id: string; name: string }): Promise<{ name: string; type: string; ttl: number; values: string[] }[]>;
  write(zone: { id: string; name: string }, name: string, type: string, ttl: number, values: string[]): Promise<void>;
  remove(zone: { id: string; name: string }, name: string, type: string): Promise<void>;
}): Pick<DnsApi, "records" | "add" | "edit" | "remove"> {
  const split = (type: string, value: string) => (type === "MX" ? { priority: Number(value.split(" ")[0]), content: value.split(" ").slice(1).join(" ") } : { content: value });
  const join = (fields: { type: string; content: string; priority?: number | undefined }) =>
    (fields.type === "MX" ? `${fields.priority ?? 10} ${fields.content}` : fields.type === "TXT" ? plainValue("TXT", fields.content) : fields.content);
  const id = (name: string, type: string, value: string) => `${type}|${name}|${value}`;
  const make = (name: string, type: string, ttl: number, value: string) => ({ id: id(name, type, value), type, name, ...split(type, value), ttl, proxiable: false, proxied: false });
  return {
    async records(zone) {
      return (await sets.read(zone)).flatMap((set) => set.values.map((value) => make(set.name, set.type, set.ttl, value)));
    },
    async add(zone, fields) {
      const set = (await sets.read(zone)).find((one) => one.name === fields.name && one.type === fields.type);
      const value = join(fields);
      await sets.write(zone, fields.name, fields.type, fields.ttl, [...new Set([...(set?.values ?? []), value])]);
      return make(fields.name, fields.type, fields.ttl, value);
    },
    async edit(zone, record, fields) {
      const [type, name, ...rest] = record.id.split("|");
      if (type !== fields.type || name !== fields.name) {
        return swap(record, fields, { add: (next) => this.add(zone, next), remove: (old) => this.remove(zone, old) });
      }
      const set = (await sets.read(zone)).find((one) => one.name === name && one.type === type);
      const old = rest.join("|");
      await sets.write(zone, fields.name, fields.type, fields.ttl, (set?.values ?? [old]).map((value) => (value === old ? join(fields) : value)));
      return make(fields.name, fields.type, fields.ttl, join(fields));
    },
    async remove(zone, record) {
      const [type = "", name = "", ...rest] = record.id.split("|");
      const value = rest.join("|");
      const left = ((await sets.read(zone)).find((one) => one.name === name && one.type === type)?.values ?? []).filter((one) => one !== value);
      if (left.length === 0) await sets.remove(zone, name, type);
      else await sets.write(zone, name, type, record.ttl, left);
    },
  };
}

const TXT_CHUNKS = /^\s*"(?:[^"\\]|\\.)*"(?:\s*"(?:[^"\\]|\\.)*")*\s*$/s;
/** One text value cut into pieces of at most 255 bytes, the most a single DNS string holds. */
function pieces(text: string): string[] {
  const all = [""];
  let size = 0;
  for (const char of text) {
    const bytes = Buffer.byteLength(char);
    if (size + bytes > 255) { all.push(""); size = 0; }
    all[all.length - 1] += char;
    size += bytes;
  }
  return all;
}

/** How a record's value is written in APIs that keep sets: names end in a dot and text is quoted. */
export function wireValue(type: string, value: string): string {
  const dotted = (host: string) => (host.endsWith(".") ? host : `${host}.`);
  if (type === "TXT") return pieces(plainValue(type, value)).map((piece) => `"${piece.replace(/["\\]/g, "\\$&")}"`).join(" ");
  if (type === "CNAME" || type === "NS") return dotted(value);
  if (type === "MX") {
    const [priority = "10", ...host] = value.split(" ");
    return `${priority} ${dotted(host.join(" "))}`;
  }
  return value;
}
export function plainValue(type: string, value: string): string {
  if (type === "TXT") {
    if (!TXT_CHUNKS.test(value)) return value;
    return [...value.matchAll(/"((?:[^"\\]|\\.)*)"/gs)].map(([, inner = ""]) => inner.replace(/\\(["\\;])/g, "$1")).join("");
  }
  if (type === "CNAME" || type === "NS") return value.replace(/\.$/, "");
  if (type === "MX") return value.replace(/\.$/, "");
  return value;
}
