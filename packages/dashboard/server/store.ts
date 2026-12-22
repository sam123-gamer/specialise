import { mkdirSync, chmodSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Message } from "@specialise/engine";
import type { Activity, Chat, ChatEvent, DayTotals, Project } from "../shared/types.ts";

/**
 * Everything the app remembers, in one file on this computer. Never keys. It
 * does hold conversations and command output, so only this user can read it.
 */
export class Store {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(path);
    if (path !== ":memory:") chmodSync(path, 0o600);
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS projects (path TEXT PRIMARY KEY, name TEXT NOT NULL, used_at TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS chats (
        id TEXT PRIMARY KEY, info TEXT NOT NULL, history TEXT, external TEXT, updated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS events (
        chat TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE, n INTEGER NOT NULL, body TEXT NOT NULL,
        PRIMARY KEY (chat, n)
      ) STRICT, WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS activity (
        id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL, chat TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY, day TEXT NOT NULL, status TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS usage (day TEXT PRIMARY KEY, tokens_in INTEGER NOT NULL, tokens_out INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    `);
    this.#countPast();
  }

  /** Counts what happened before these totals were kept. Runs once. */
  #countPast(): void {
    if (this.setting("counted", false)) return;
    this.#db.exec("BEGIN");
    try {
      this.#db.exec(`
        INSERT INTO runs (day, status) SELECT date(body->>'at', 'localtime'), body->>'status' FROM events
          WHERE body->>'type' = 'run_finished' AND body->>'agent' IS NULL;
        INSERT INTO usage SELECT date(body->>'at', 'localtime') AS day,
            coalesce(sum((body->>'$.usage.input') + (body->>'$.usage.cacheRead') + (body->>'$.usage.cacheWrite')), 0), coalesce(sum(body->>'$.usage.output'), 0)
          FROM events WHERE body->>'type' = 'model_answered' AND body->>'usage' IS NOT NULL GROUP BY day;
      `);
      this.saveSetting("counted", true);
      this.#db.exec("COMMIT");
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Daily totals. They stay when a chat is deleted. */
  addRun(status: string): void {
    this.#db.prepare("INSERT INTO runs (day, status) VALUES (date('now', 'localtime'), ?)").run(status);
  }

  addUsage(tokensIn: number, tokensOut: number): void {
    this.#db.prepare(`INSERT INTO usage VALUES (date('now', 'localtime'), ?, ?)
      ON CONFLICT (day) DO UPDATE SET tokens_in = tokens_in + excluded.tokens_in, tokens_out = tokens_out + excluded.tokens_out`)
      .run(tokensIn, tokensOut);
  }

  /** The last days, oldest first, with quiet days included. */
  days(count: number): DayTotals[] {
    return this.#db.prepare(`
      WITH RECURSIVE back(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM back WHERE n + 1 < ?)
      SELECT date('now', 'localtime', '-' || n || ' days') AS day,
        (SELECT count(*) FROM runs WHERE runs.day = date('now', 'localtime', '-' || n || ' days')) AS runs,
        (SELECT count(*) FROM runs WHERE runs.day = date('now', 'localtime', '-' || n || ' days') AND status = 'completed') AS finished,
        coalesce((SELECT tokens_in FROM usage WHERE usage.day = date('now', 'localtime', '-' || n || ' days')), 0) AS tokensIn,
        coalesce((SELECT tokens_out FROM usage WHERE usage.day = date('now', 'localtime', '-' || n || ' days')), 0) AS tokensOut
      FROM back ORDER BY day`).all(count) as unknown as DayTotals[];
  }

  close(): void {
    this.#db.close();
  }

  projects(): Project[] {
    return this.#db.prepare("SELECT path, name FROM projects ORDER BY used_at DESC").all() as unknown as Project[];
  }

  useProject({ path, name }: Project): void {
    this.#db.prepare("INSERT INTO projects VALUES (?, ?, ?) ON CONFLICT (path) DO UPDATE SET used_at = excluded.used_at")
      .run(path, name, new Date().toISOString());
  }

  removeProject(path: string): void {
    this.#db.prepare("DELETE FROM projects WHERE path = ?").run(path);
  }

  chats(): Chat[] {
    return this.#db.prepare("SELECT info FROM chats ORDER BY updated_at DESC").all()
      .map((row) => JSON.parse(row.info as string) as Chat);
  }

  saveChat(chat: Chat): void {
    this.#db.prepare(`INSERT INTO chats (id, info, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET info = excluded.info, updated_at = excluded.updated_at`)
      .run(chat.id, JSON.stringify(chat), chat.updatedAt);
  }

  removeChat(id: string): void {
    this.#db.prepare("DELETE FROM chats WHERE id = ?").run(id);
  }

  /** The conversation as the model sees it, which is what lets a chat carry on after a restart. */
  history(chat: string): Message[] {
    const row = this.#db.prepare("SELECT history FROM chats WHERE id = ?").get(chat);
    return typeof row?.history === "string" ? JSON.parse(row.history) as Message[] : [];
  }

  saveHistory(chat: string, history: readonly Message[]): void {
    this.#db.prepare("UPDATE chats SET history = ? WHERE id = ?").run(JSON.stringify(history), chat);
  }

  /** A connected agent's own id for the conversation. */
  external(chat: string): string | null {
    return (this.#db.prepare("SELECT external FROM chats WHERE id = ?").get(chat)?.external as string | null | undefined) ?? null;
  }

  saveExternal(chat: string, id: string): void {
    this.#db.prepare("UPDATE chats SET external = ? WHERE id = ?").run(id, chat);
  }

  events(chat: string): ChatEvent[] {
    return this.#db.prepare("SELECT body FROM events WHERE chat = ? ORDER BY n").all(chat)
      .map((row) => JSON.parse(row.body as string) as ChatEvent);
  }

  lastEvent(chat: string): number {
    return (this.#db.prepare("SELECT max(n) AS n FROM events WHERE chat = ?").get(chat)?.n as number | null) ?? 0;
  }

  addEvent(chat: string, event: ChatEvent): void {
    this.#db.prepare("INSERT INTO events VALUES (?, ?, ?)").run(chat, event.n, JSON.stringify(event));
  }

  log(kind: string, title: string, detail = "", chatId: string | null = null): void {
    this.#db.prepare("INSERT INTO activity (at, kind, title, detail, chat) VALUES (?, ?, ?, ?, ?)")
      .run(new Date().toISOString(), kind, title, detail, chatId);
  }

  activity(query: string, limit: number): Activity[] {
    const like = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
    return this.#db.prepare(`SELECT at, kind, title, detail, chat AS chatId FROM activity
      WHERE title LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\' ORDER BY id DESC LIMIT ?`)
      .all(like, like, limit) as unknown as Activity[];
  }

  atomic<T>(operation: () => T): T {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.#db.exec("COMMIT");
      return result;
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  setting<T>(name: string, fallback: T): T {
    const row = this.#db.prepare("SELECT value FROM settings WHERE name = ?").get(name);
    return row ? JSON.parse(row.value as string) as T : fallback;
  }

  saveSetting(name: string, value: unknown): void {
    this.#db.prepare("INSERT INTO settings VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value")
      .run(name, JSON.stringify(value));
  }
}
