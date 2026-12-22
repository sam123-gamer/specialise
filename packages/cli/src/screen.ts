/** Owns the terminal while the app is open, and always gives it back. */
import { emitKeypressEvents } from "node:readline";
import type { ReadStream, WriteStream } from "node:tty";
import type { Key } from "./editor.ts";
import { paint, type ColourDepth, type Line, type Theme } from "./text.ts";

export interface Frame {
  lines: Line[];
  /** Null hides the cursor. */
  cursor: { row: number; column: number } | null;
}

const ENTER = "\x1b[?1049h\x1b[?2004h\x1b[?1007h\x1b[2J";
const LEAVE = "\x1b[0m\x1b[?2026l\x1b[?1007l\x1b[?2004l\x1b[?25h\x1b[?1049l";

const TRUE_COLOUR_APPS = new Set(["iTerm.app", "WezTerm", "ghostty", "vscode", "Hyper", "Tabby"]);

/** No colour for NO_COLOR and dumb terminals, 24-bit where the terminal says so, 256 otherwise. */
export function colourDepth(env: NodeJS.ProcessEnv): ColourDepth {
  if (env.NO_COLOR || env.TERM === "dumb") return "none";
  if (/truecolor|24bit/i.test(env.COLORTERM ?? "") || /-direct|truecolor/.test(env.TERM ?? "")) return "full";
  return TRUE_COLOUR_APPS.has(env.TERM_PROGRAM ?? "") ? "full" : "256";
}

/** COLORFGBG is "foreground;background" in the 16 basic colours. 7 and 9 to 15 are light. */
export function themeFromEnv(env: NodeJS.ProcessEnv): Theme | null {
  const forced = env.SPECIALISE_THEME;
  if (forced === "light" || forced === "dark") return forced;
  const background = Number(env.COLORFGBG?.split(";").at(-1));
  if (env.COLORFGBG === undefined || !Number.isInteger(background)) return null;
  return background === 7 || (background >= 9 && background <= 15) ? "light" : "dark";
}

/** Reads the colour a terminal reports for its background, as in "\x1b]11;rgb:ffff/ffff/ffff". */
export function themeFromReply(reply: string): Theme | null {
  const match = /\x1b\]11;rgb:([0-9a-f]{1,4})\/([0-9a-f]{1,4})\/([0-9a-f]{1,4})/i.exec(reply);
  if (!match) return null;
  const [r, g, b] = match.slice(1).map((part) => parseInt(part, 16) / (16 ** part.length - 1)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5 ? "light" : "dark";
}

/**
 * Asks the terminal for its background colour, so the app matches a light or
 * dark window. Every terminal answers the second question, so the wait is short.
 */
export async function detectTheme(input: ReadStream, output: WriteStream, env: NodeJS.ProcessEnv, timeoutMs = 400): Promise<Theme> {
  const known = themeFromEnv(env);
  if (known) return known;
  // Without colour the palette doesn't matter, so don't ask.
  if (!input.isTTY || !output.isTTY || colourDepth(env) === "none") return "dark";
  const { promise, resolve } = Promise.withResolvers<Theme>();
  let reply = "";
  const onData = (chunk: Buffer) => {
    reply += chunk.toString("latin1");
    if (/\x1b\[\?[\d;]*c/.test(reply)) resolve(themeFromReply(reply) ?? "dark");
  };
  const timer = setTimeout(() => resolve(themeFromReply(reply) ?? "dark"), timeoutMs);
  input.setRawMode(true);
  input.on("data", onData);
  input.resume();
  output.write("\x1b]11;?\x1b\\\x1b[c");
  try {
    return await promise;
  } finally {
    clearTimeout(timer);
    input.off("data", onData);
    input.pause();
    input.setRawMode(false);
  }
}

export class Screen {
  readonly #input: ReadStream;
  readonly #output: WriteStream;
  readonly #depth: ColourDepth;
  readonly #theme: Theme;
  #painted: string[] = [];
  #open = false;

  constructor(input: ReadStream, output: WriteStream, { theme = "dark", env = process.env }: { theme?: Theme; env?: NodeJS.ProcessEnv } = {}) {
    this.#input = input;
    this.#output = output;
    this.#theme = theme;
    this.#depth = colourDepth(env);
  }

  get columns(): number {
    return Math.max(20, this.#output.columns || 80);
  }

  get rows(): number {
    return Math.max(8, this.#output.rows || 24);
  }

  open(handlers: { key(key: Key): void; paste(text: string): void; resize(): void; hangUp(): void }): void {
    this.#open = true;
    process.on("exit", () => this.close());
    this.#input.setRawMode(true);
    // Without this, a lone Escape waits half a second in case more follows.
    emitKeypressEvents(this.#input, { escapeCodeTimeout: 50 } as never);
    let pasted: string | null = null;
    this.#input.on("keypress", (text: string | undefined, key: { name?: string; ctrl?: boolean; meta?: boolean; sequence?: string }) => {
      if (key.name === "paste-start") pasted = "";
      else if (key.name === "paste-end") {
        handlers.paste(pasted ?? "");
        pasted = null;
      } else if (pasted !== null) pasted += text ?? key.sequence ?? "";
      else handlers.key({ name: key.name, ctrl: key.ctrl, meta: key.meta, text: text ?? "" });
    });
    this.#input.on("end", handlers.hangUp);
    this.#input.on("error", handlers.hangUp);
    this.#output.on("error", handlers.hangUp);
    this.#output.on("resize", () => {
      this.#painted = [];
      handlers.resize();
    });
    this.#output.write(ENTER);
    this.#input.resume();
  }

  /** Writes only the rows that changed. */
  draw({ lines, cursor }: Frame): void {
    if (!this.#open) return;
    let out = "\x1b[?2026h\x1b[?25l";
    lines.forEach((line, row) => {
      const painted = paint(line, this.#depth, this.#theme);
      if (this.#painted[row] === painted) return;
      this.#painted[row] = painted;
      out += `\x1b[${row + 1};1H${painted}`;
    });
    if (cursor) out += `\x1b[${cursor.row + 1};${cursor.column + 1}H\x1b[?25h`;
    this.#output.write(`${out}\x1b[?2026l`);
  }

  close(): void {
    if (!this.#open) return;
    this.#open = false;
    this.#output.write(LEAVE);
    if (this.#input.isTTY) this.#input.setRawMode(false);
    this.#input.pause();
  }
}
