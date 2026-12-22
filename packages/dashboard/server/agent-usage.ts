/**
 * How much coding agents on this computer have used, read from their own local records.
 * Only numbers, model names, session ids and times are kept: never message text, keys or account details.
 * Files are read from where they last stopped, so nothing is read twice.
 */
import { createReadStream, watch, type FSWatcher } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type { AgentUsage, UsageTotals } from "../shared/machine.ts";
import type { Chat, DayTotals } from "../shared/types.ts";

/** One model request. */
export interface UsageRecord {
  at: number; model: string; session: string; input: number; output: number; cached: number;
  /** For records counted once across files: their key in `seen`. */
  key?: string;
}

interface FileState {
  size: number;
  mtime: number;
  /** For logs: how far they've been read, up to the last whole line. */
  offset: number;
  records: UsageRecord[];
  /** Codex writes its model once per turn, and sometimes repeats a count. */
  model: string;
  lastTotal: string;
}
const fresh = (): FileState => ({ size: 0, mtime: 0, offset: 0, records: [], model: "", lastTotal: "" });

const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, "0");
/** Like 2026-12-22, in this computer's time zone. */
export const localDay = (ms: number): string => {
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
/** The last `count` days, oldest first, ending today. */
export function lastDays(count: number, now: number): string[] {
  const today = new Date(now);
  return Array.from({ length: count }, (_, i) => localDay(new Date(today.getFullYear(), today.getMonth(), today.getDate() - (count - 1 - i), 12).getTime()));
}
/** Records older than this are dropped: the start of the day 14 days ago. */
const windowStart = (now: number) => {
  const today = new Date(now);
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() - 14).getTime();
};

const n = z.number().nonnegative().catch(0);
const time = (value: unknown) => (typeof value === "string" || typeof value === "number" ? new Date(value).getTime() : NaN);

// Line readers. Each takes one line or file of an agent's records and returns only the numbers.

const ClaudeLine = z.object({
  type: z.literal("assistant"),
  timestamp: z.string(),
  sessionId: z.string().catch(""),
  requestId: z.string().optional(),
  message: z.object({
    id: z.string(),
    model: z.string().catch("unknown"),
    usage: z.object({ input_tokens: n, output_tokens: n, cache_creation_input_tokens: n.optional(), cache_read_input_tokens: n.optional() }),
  }),
});
/** Claude Code repeats a message's line while it streams: `seen` counts each message and request once. */
export function claudeLine(line: string, seen: Set<string>): UsageRecord | null {
  if (!line.includes('"assistant"') || !line.includes('"usage"')) return null;
  let parsed;
  try {
    parsed = ClaudeLine.safeParse(JSON.parse(line));
  } catch {
    return null;
  }
  if (!parsed.success || parsed.data.message.model === "<synthetic>") return null;
  const { timestamp, sessionId, requestId, message } = parsed.data;
  const key = `${message.id}:${requestId ?? ""}`;
  if (seen.has(key)) return null;
  seen.add(key);
  const { usage } = message;
  return {
    at: time(timestamp), model: message.model, session: sessionId, key,
    input: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0), output: usage.output_tokens, cached: usage.cache_read_input_tokens ?? 0,
  };
}

const CodexLine = z.union([
  z.object({ type: z.literal("turn_context"), payload: z.object({ model: z.string() }) }),
  z.object({
    type: z.literal("event_msg"), timestamp: z.string(),
    payload: z.object({
      type: z.literal("token_count"),
      info: z.object({
        total_token_usage: z.unknown().optional(),
        last_token_usage: z.object({ input_tokens: n, cached_input_tokens: n.optional(), output_tokens: n }),
      }).nullable(),
    }),
  }),
]);
/** Codex counts input including what came from the cache, so the cached part is taken out of `input`. */
export function codexLine(line: string, file: Pick<FileState, "model" | "lastTotal">, session: string): UsageRecord | null {
  if (!line.includes('"token_count"') && !line.includes('"turn_context"')) return null;
  let parsed;
  try {
    parsed = CodexLine.safeParse(JSON.parse(line));
  } catch {
    return null;
  }
  if (!parsed.success) return null;
  const { data } = parsed;
  if (data.type === "turn_context") {
    file.model = data.payload.model;
    return null;
  }
  const { info } = data.payload;
  if (!info) return null;
  // Codex sometimes sends the same count twice; the running total shows it.
  const total = JSON.stringify(info.total_token_usage ?? null);
  if (info.total_token_usage !== undefined && total === file.lastTotal) return null;
  file.lastTotal = total;
  const usage = info.last_token_usage;
  const cached = Math.min(usage.cached_input_tokens ?? 0, usage.input_tokens);
  return { at: time(data.timestamp), model: file.model || "unknown", session, input: usage.input_tokens - cached, output: usage.output_tokens, cached };
}

const OpenCodeMessage = z.object({
  role: z.string(),
  sessionID: z.string().catch(""),
  modelID: z.string().catch("unknown"),
  time: z.object({ created: z.number() }),
  tokens: z.object({ input: n, output: n, reasoning: n.optional(), cache: z.object({ read: n, write: n }).partial().optional() }),
});
/** One OpenCode message, as stored in its own file or in its database. */
export function openCodeMessage(json: string, session = ""): UsageRecord | null {
  let parsed;
  try {
    parsed = OpenCodeMessage.safeParse(JSON.parse(json));
  } catch {
    return null;
  }
  if (!parsed.success || parsed.data.role !== "assistant") return null;
  const { tokens, time: when, modelID, sessionID } = parsed.data;
  return {
    at: when.created, model: modelID, session: sessionID || session,
    input: tokens.input + (tokens.cache?.write ?? 0), output: tokens.output + (tokens.reasoning ?? 0), cached: tokens.cache?.read ?? 0,
  };
}

const GeminiSession = z.object({
  sessionId: z.string().catch(""),
  messages: z.array(z.object({
    type: z.string().catch(""),
    timestamp: z.string().catch(""),
    model: z.string().optional(),
    tokens: z.object({ input: n, output: n, cached: n.optional(), thoughts: n.optional() }).optional(),
  }).catch({ type: "", timestamp: "" })),
});
/** A Gemini CLI session file. Older versions keep no token counts, and give nothing here. */
export function geminiSession(json: string, session: string): UsageRecord[] {
  let parsed;
  try {
    parsed = GeminiSession.safeParse(JSON.parse(json));
  } catch {
    return [];
  }
  if (!parsed.success) return [];
  return parsed.data.messages.flatMap(({ type, timestamp, model, tokens }) => {
    if (type !== "gemini" || !tokens) return [];
    const cached = Math.min(tokens.cached ?? 0, tokens.input);
    return [{ at: time(timestamp), model: model ?? "unknown", session: parsed.data.sessionId || session, input: tokens.input - cached, output: tokens.output + (tokens.thoughts ?? 0), cached }];
  });
}

/** Reads a log from `offset` to its end and calls `line` for each whole line. Returns where it stopped: after the last line break. */
export async function readLines(path: string, offset: number, line: (text: string) => void): Promise<number> {
  let carry: Buffer = Buffer.alloc(0);
  let read = offset;
  for await (const chunk of createReadStream(path, { start: offset, highWaterMark: 1 << 20 })) {
    const buffer = carry.length ? Buffer.concat([carry, chunk as Buffer]) : (chunk as Buffer);
    // A line break byte never appears inside a longer UTF-8 character, so splitting the bytes here is safe.
    const end = buffer.lastIndexOf(10);
    if (end < 0) {
      carry = buffer;
      continue;
    }
    for (const text of buffer.subarray(0, end).toString("utf8").split("\n")) if (text) line(text);
    read += end + 1;
    carry = Buffer.from(buffer.subarray(end + 1));
  }
  return read;
}

async function walk(root: string, keep: (path: string) => boolean, depth = 6): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(entries.map(async (entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) return depth > 0 ? walk(path, keep, depth - 1) : [];
    return entry.isFile() && keep(path) ? [path] : [];
  }));
  return found.flat();
}

/** Where one agent keeps its records, and how to read them. */
export interface Source {
  id: string;
  name: string;
  /** As shown, such as ~/.claude/projects. */
  label: string;
  /** The folder watched for changes. Missing means the agent isn't on this computer. */
  root: string;
  /** The files that may hold records newer than `since`. */
  files(since: number): Promise<string[]>;
  /** For logs that only grow: read one line. */
  line?(text: string, file: FileState, path: string, seen: Set<string>): UsageRecord | null;
  /** For files rewritten in place: read the whole file. */
  whole?(text: string, path: string): UsageRecord[];
  /** For a database: read every record again when it changes. */
  database?(path: string): UsageRecord[] | string;
  /** Said when the agent is here but its records hold no token counts. */
  silent?: string;
}

const tilde = (home: string, path: string) => (path.startsWith(home) ? "~" + path.slice(home.length) : path);

/** The agents SPECIALISE knows how to read, in the order they're shown. */
export function sources(home = homedir(), env: NodeJS.ProcessEnv = process.env): Source[] {
  const claude = join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects");
  const codex = join(env.CODEX_HOME || join(home, ".codex"), "sessions");
  const openCodeData = join(env.XDG_DATA_HOME || join(home, ".local", "share"), "opencode");
  const openCodeFiles = join(openCodeData, "storage", "message");
  const gemini = join(home, ".gemini");
  return [
    {
      id: "claude-code", name: "Claude Code", label: tilde(home, claude), root: claude,
      files: async (since) => (await Promise.all((await walk(claude, (path) => path.endsWith(".jsonl")))
        .map(async (path) => ((await stat(path).catch(() => null))?.mtimeMs ?? 0) >= since ? path : null))).filter((path) => path !== null),
      line: (text, _file, _path, seen) => claudeLine(text, seen),
    },
    {
      id: "codex", name: "Codex", label: tilde(home, codex), root: codex,
      // Sessions are filed by the day they started: only the recent days' folders are looked at.
      files: async (since) => {
        const days = lastDays(Math.ceil((Date.now() - since) / DAY) + 2, Date.now() + DAY);
        const found = await Promise.all(days.map((day) => walk(join(codex, ...day.split("-")), (path) => /rollout-.*\.jsonl$/.test(path), 0)));
        return found.flat();
      },
      line: (text, file, path) => codexLine(text, file, path),
    },
    {
      id: "opencode", name: "OpenCode", label: tilde(home, openCodeData), root: openCodeData,
      files: async (since) => {
        const database = join(openCodeData, "opencode.db");
        const files = await walk(openCodeFiles, (path) => path.endsWith(".json"), 2);
        const recent = (await Promise.all(files.map(async (path) => ((await stat(path).catch(() => null))?.mtimeMs ?? 0) >= since ? path : null))).filter((path) => path !== null);
        return (await stat(database).catch(() => null)) ? [...recent, database] : recent;
      },
      whole: (text, path) => {
        const record = openCodeMessage(text, relative(openCodeFiles, path).split("/")[0]);
        return record ? [record] : [];
      },
      database: (path) => {
        // Newer OpenCode keeps messages in a database. Its layout isn't documented, so this reads it only if it looks as expected.
        let db: DatabaseSync | null = null;
        try {
          db = new DatabaseSync(path, { readOnly: true });
          const rows = db.prepare("SELECT session_id AS session, data FROM message").all() as { session: unknown; data: unknown }[];
          return rows.flatMap(({ session, data }) => {
            const record = typeof data === "string" ? openCodeMessage(data, typeof session === "string" ? session : "") : null;
            return record ? [record] : [];
          });
        } catch {
          return "This version of OpenCode keeps its records in a form SPECIALISE can't read yet.";
        } finally {
          db?.close();
        }
      },
    },
    {
      id: "gemini", name: "Gemini CLI", label: "~/.gemini", root: gemini,
      files: async (since) => (await Promise.all((await walk(join(gemini, "tmp"), (path) => /\/chats\/[^/]+\.json$/.test(path), 3))
        .map(async (path) => ((await stat(path).catch(() => null))?.mtimeMs ?? 0) >= since ? path : null))).filter((path) => path !== null),
      whole: (text, path) => geminiSession(text, path),
      silent: "Gemini CLI on this computer hasn't saved any token counts.",
    },
  ];
}

const zero = (): UsageTotals => ({ input: 0, output: 0, cached: 0, requests: 0 });
const add = (totals: UsageTotals, record: UsageRecord) => {
  totals.input += record.input;
  totals.output += record.output;
  totals.cached += record.cached;
  totals.requests += 1;
};

/** Adds up one agent's records into what the page shows. */
export function summarize({ note, ...meta }: Pick<AgentUsage, "id" | "name" | "found" | "source"> & { note?: string | undefined }, records: UsageRecord[], now: number, lastFile = 0): AgentUsage {
  const days = lastDays(14, now);
  const week = new Set(days.slice(-7));
  const today = days.at(-1);
  const byDay = new Map(days.map((day) => [day, { day, input: 0, output: 0 }]));
  const totals = { today: zero(), week: zero() };
  const sessions = new Set<string>();
  const models = new Map<string, number>();
  let last = lastFile;
  for (const record of records) {
    if (!Number.isFinite(record.at)) continue;
    last = Math.max(last, record.at);
    const day = localDay(record.at);
    const slot = byDay.get(day);
    if (!slot) continue;
    slot.input += record.input;
    slot.output += record.output;
    models.set(record.model, (models.get(record.model) ?? 0) + record.input + record.output);
    if (week.has(day)) {
      add(totals.week, record);
      if (record.session) sessions.add(record.session);
    }
    if (day === today) add(totals.today, record);
  }
  return {
    ...meta, ...(note ? { note } : {}),
    sessions: sessions.size, lastActive: last ? new Date(last).toISOString() : null, ...totals,
    byDay: [...byDay.values()],
    models: [...models].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([model, tokens]) => ({ model, tokens })),
  };
}

/** SPECIALISE's own usage, from its history. */
export function ownUsage(days: DayTotals[], chats: Pick<Chat, "model" | "updatedAt" | "tokensIn" | "tokensOut">[], now = Date.now()): AgentUsage {
  const recent = days.slice(-14);
  const sum = (list: DayTotals[]): UsageTotals => list.reduce((all, day) => ({
    input: all.input + day.tokensIn, output: all.output + day.tokensOut, cached: 0, requests: all.requests + day.runs,
  }), zero());
  const weekAgo = new Date(lastDays(7, now)[0] + "T00:00").getTime();
  const fortnight = windowStart(now);
  const models = new Map<string, number>();
  for (const chat of chats) {
    if (Date.parse(chat.updatedAt) < fortnight || chat.tokensIn + chat.tokensOut === 0) continue;
    const model = chat.model ?? "default";
    models.set(model, (models.get(model) ?? 0) + chat.tokensIn + chat.tokensOut);
  }
  const latest = chats.reduce<string | null>((last, chat) => (!last || chat.updatedAt > last ? chat.updatedAt : last), null);
  return {
    id: "specialise", name: "SPECIALISE", found: true, source: "SPECIALISE's own history",
    sessions: chats.filter((chat) => Date.parse(chat.updatedAt) >= weekAgo).length, lastActive: latest,
    today: sum(recent.slice(-1)), week: sum(recent.slice(-7)),
    byDay: recent.map(({ day, tokensIn, tokensOut }) => ({ day, input: tokensIn, output: tokensOut })),
    models: [...models].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([model, tokens]) => ({ model, tokens })),
  };
}

interface AgentState { files: Map<string, FileState>; seen: Set<string>; note?: string | undefined; found: boolean; lastFile: number }

/** Keeps every agent's totals, reading only what's new, and says when they change while someone is looking. */
export class AgentUsageReader {
  readonly #sources: Source[];
  readonly #state = new Map<string, AgentState>();
  readonly #own: (() => AgentUsage) | undefined;
  readonly #changed: () => void;
  readonly #now: () => number;
  readonly #debounce: number;
  readonly #idle: number;
  #reading: Promise<AgentUsage[]> | null = null;
  #again = false;
  #watchers = new Map<string, FSWatcher>();
  #timer: ReturnType<typeof setTimeout> | null = null;
  #idleTimer: ReturnType<typeof setTimeout> | null = null;
  #shown = "";

  constructor(options: { sources?: Source[]; own?: () => AgentUsage; changed?: () => void; now?: () => number; debounce?: number; idle?: number } = {}) {
    this.#sources = options.sources ?? sources();
    this.#own = options.own;
    this.#changed = options.changed ?? (() => {});
    this.#now = options.now ?? Date.now;
    this.#debounce = options.debounce ?? 2000;
    this.#idle = options.idle ?? 15 * 60_000;
  }

  /** Brings the totals up to date and watches for more for a while. */
  async read(): Promise<AgentUsage[]> {
    const result = await this.#refresh();
    this.#shown = JSON.stringify(result);
    this.#watch();
    return result;
  }

  close(): void {
    for (const watcher of this.#watchers.values()) watcher.close();
    this.#watchers.clear();
    if (this.#timer) clearTimeout(this.#timer);
    if (this.#idleTimer) clearTimeout(this.#idleTimer);
    this.#timer = this.#idleTimer = null;
  }

  /** One refresh at a time. A change during one asks for another straight after. */
  #refresh(): Promise<AgentUsage[]> {
    if (this.#reading) {
      this.#again = true;
      return this.#reading;
    }
    const reading = (async () => {
      try {
        let result = await this.#readAll();
        while (this.#again) {
          this.#again = false;
          result = await this.#readAll();
        }
        return result;
      } finally {
        this.#reading = null;
      }
    })();
    this.#reading = reading;
    return reading;
  }

  async #readAll(): Promise<AgentUsage[]> {
    const now = this.#now();
    const since = windowStart(now);
    const agents = await Promise.all(this.#sources.map(async (source) => {
      const state: AgentState = this.#state.get(source.id) ?? { files: new Map(), seen: new Set<string>(), found: false, lastFile: 0 };
      this.#state.set(source.id, state);
      state.found = (await stat(source.root).catch(() => null))?.isDirectory() ?? false;
      if (state.found) await this.#readSource(source, state, since);
      const records = [...state.files.values()].flatMap((file) => file.records);
      const note = state.note ?? (state.found && source.silent && records.length === 0 ? source.silent : undefined);
      return summarize({ id: source.id, name: source.name, found: state.found, source: source.label, note }, records, now, state.lastFile);
    }));
    return this.#own ? [...agents, this.#own()] : agents;
  }

  async #readSource(source: Source, state: AgentState, since: number): Promise<void> {
    const paths = await source.files(since);
    state.note = undefined;
    for (const path of paths) {
      const info = await stat(path).catch(() => null);
      if (!info) continue;
      state.lastFile = Math.max(state.lastFile, info.mtimeMs);
      let file = state.files.get(path);
      if (file && file.size === info.size && file.mtime === info.mtimeMs) continue;
      if (path.endsWith(".db") && source.database) {
        const found = source.database(path);
        if (typeof found === "string") state.note = found;
        state.files.set(path, { ...fresh(), size: info.size, mtime: info.mtimeMs, records: typeof found === "string" ? [] : found });
        continue;
      }
      if (source.line) {
        // A log that shrank was replaced: read it again from the start.
        if (!file || info.size < file.offset) {
          for (const { key } of file?.records ?? []) if (key) state.seen.delete(key);
          file = fresh();
          // A file last touched before the window holds nothing worth counting: start at its end.
          if (info.mtimeMs < since) file.offset = info.size;
        }
        const current = file;
        current.offset = await readLines(path, current.offset, (text) => {
          const record = source.line!(text, current, path, state.seen);
          if (record && record.at >= since) current.records.push(record);
        }).catch(() => current.offset);
        current.size = info.size;
        current.mtime = info.mtimeMs;
        state.files.set(path, current);
      } else if (source.whole) {
        const text = await readFile(path, "utf8").catch(() => null);
        if (text === null) continue;
        state.files.set(path, { ...fresh(), size: info.size, mtime: info.mtimeMs, records: source.whole(text, path).filter((record) => record.at >= since) });
      }
    }
    // Forget what fell out of the window.
    for (const [path, file] of state.files) {
      file.records = file.records.filter((record) => record.at >= since);
      if (!paths.includes(path) && file.records.length === 0) state.files.delete(path);
    }
  }

  /** Watches each agent's folder while someone has asked recently. Stops after a quiet spell. */
  #watch(): void {
    if (this.#idleTimer) clearTimeout(this.#idleTimer);
    this.#idleTimer = setTimeout(() => this.close(), this.#idle);
    this.#idleTimer.unref?.();
    for (const source of this.#sources) {
      if (this.#watchers.has(source.id) || !this.#state.get(source.id)?.found) continue;
      try {
        const watcher = watch(source.root, { recursive: true, persistent: false }, () => this.#soon());
        watcher.on("error", () => {
          watcher.close();
          this.#watchers.delete(source.id);
        });
        this.#watchers.set(source.id, watcher);
      } catch {
        // Some systems can't watch a whole tree; the page still refreshes when it asks.
      }
    }
  }

  #soon(): void {
    if (this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.#refresh().then((result) => {
        const shown = JSON.stringify(result);
        if (shown === this.#shown) return;
        this.#shown = shown;
        this.#changed();
      }, () => {});
    }, this.#debounce);
    this.#timer.unref?.();
  }
}
