/** The text being typed and where the cursor is. */
import { graphemes, width } from "./text.ts";

export interface Key {
  name?: string | undefined;
  ctrl?: boolean | undefined;
  meta?: boolean | undefined;
  /** The characters typed, if any. */
  text: string;
}

export class Editor {
  #before: string[] = [];
  #after: string[] = [];

  get text(): string {
    return [...this.#before, ...this.#after].join("");
  }

  set text(value: string) {
    this.#before = graphemes(value);
    this.#after = [];
  }

  insert(text: string): void {
    this.#before = graphemes(this.#before.join("") + text);
  }

  /** Returns false for keys it has no use for. */
  press({ name, ctrl, meta, text }: Key): boolean {
    const isWord = (character: string | undefined) => character !== undefined && /[\p{L}\p{N}_]/u.test(character);
    if (ctrl && name === "a" || name === "home") this.#move(-this.#lineStart());
    else if (ctrl && name === "e" || name === "end") this.#move(this.#lineEnd());
    else if (ctrl && name === "u") this.#before.splice(this.#before.length - this.#lineStart());
    else if (ctrl && name === "k") this.#after.splice(0, this.#lineEnd());
    else if (ctrl && name === "w" || meta && name === "backspace") {
      while (this.#before.length > 0 && !isWord(this.#before.at(-1))) this.#before.pop();
      while (isWord(this.#before.at(-1))) this.#before.pop();
    } else if (meta && (name === "b" || name === "left")) {
      while (this.#before.length > 0 && !isWord(this.#before.at(-1))) this.#move(-1);
      while (isWord(this.#before.at(-1))) this.#move(-1);
    } else if (meta && (name === "f" || name === "right")) {
      while (this.#after.length > 0 && !isWord(this.#after[0])) this.#move(1);
      while (isWord(this.#after[0])) this.#move(1);
    } else if (name === "left") this.#move(-1);
    else if (name === "right") this.#move(1);
    else if (name === "backspace") this.#before.pop();
    else if (name === "delete" || ctrl && name === "d") this.#after.shift();
    else if (!ctrl && !meta && text !== "" && !/[\x00-\x1f\x7f]/.test(text)) this.insert(text);
    else return false;
    return true;
  }

  /** Moves between typed lines. Returns false if there's no line that way. */
  moveLine(direction: -1 | 1): boolean {
    const column = this.#lineStart();
    if (direction === -1) {
      if (column === this.#before.length) return false;
      this.#move(-column - 1);
      this.#move(-Math.max(0, this.#lineStart() - column));
    } else {
      const toEnd = this.#lineEnd();
      if (toEnd === this.#after.length) return false;
      this.#move(toEnd + 1);
      this.#move(Math.min(column, this.#lineEnd()));
    }
    return true;
  }

  /** Splits the text into rows of this width and finds the cursor. */
  layout(columns: number): { rows: string[]; row: number; column: number } {
    const rows = [""];
    let used = 0;
    let cursor = { row: 0, column: 0 };
    const place = (character: string) => {
      if (character === "\n") {
        rows.push("");
        used = 0;
        return;
      }
      const cells = width(character);
      if (used + cells > columns) {
        rows.push("");
        used = 0;
      }
      rows[rows.length - 1] += character;
      used += cells;
    };
    for (const character of this.#before) place(character);
    if (used >= columns) {
      rows.push("");
      used = 0;
    }
    cursor = { row: rows.length - 1, column: used };
    for (const character of this.#after) place(character);
    return { rows, ...cursor };
  }

  #move(by: number): void {
    if (by < 0) this.#after.unshift(...this.#before.splice(Math.max(0, this.#before.length + by)));
    else this.#before.push(...this.#after.splice(0, by));
  }

  /** Characters between the start of this line and the cursor. */
  #lineStart(): number {
    return this.#before.length - 1 - this.#before.lastIndexOf("\n");
  }

  #lineEnd(): number {
    const end = this.#after.indexOf("\n");
    return end === -1 ? this.#after.length : end;
  }
}
