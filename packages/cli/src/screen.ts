/** Owns the terminal while the app is open, and always gives it back. */
import { emitKeypressEvents } from "node:readline";
import type { ReadStream, WriteStream } from "node:tty";
import type { Key } from "./editor.ts";
import { paint, type ColourDepth, type Line } from "./text.ts";

export interface Frame {
  lines: Line[];
  /** Null hides the cursor. */
  cursor: { row: number; column: number } | null;
}

const ENTER = "\x1b[?1049h\x1b[?2004h\x1b[?1007h\x1b[2J";
const LEAVE = "\x1b[0m\x1b[?2026l\x1b[?1007l\x1b[?2004l\x1b[?25h\x1b[?1049l";

function colourDepth(env: NodeJS.ProcessEnv): ColourDepth {
  if (env.NO_COLOR || env.TERM === "dumb") return "none";
  return /truecolor|24bit/i.test(env.COLORTERM ?? "") ? "full" : "256";
}

export class Screen {
  readonly #input: ReadStream;
  readonly #output: WriteStream;
  readonly #depth = colourDepth(process.env);
  #painted: string[] = [];
  #open = false;

  constructor(input: ReadStream, output: WriteStream) {
    this.#input = input;
    this.#output = output;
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
      const painted = paint(line, this.#depth);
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
