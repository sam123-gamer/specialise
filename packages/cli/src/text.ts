/** Styled text measured in terminal cells. Everything on screen is built from these lines. */
import { stripVTControlCharacters } from "node:util";
import stringWidth from "string-width";

export type Colour =
  | "ground" | "panel" | "raised" | "selected" | "line" | "ink" | "soft" | "faint"
  | "blue" | "sky" | "deep" | "onBlue" | "green" | "red" | "added" | "removed";

/** A point between two colours, for the few gradients: the brand, progress bars and the approval edge. */
export interface Shade {
  mix: readonly [Colour, Colour];
  at: number;
}

export type Paint = Colour | Shade;

export interface Style {
  fg?: Paint;
  bg?: Paint;
  bold?: boolean;
  dim?: boolean;
}

export interface Span extends Style {
  text: string;
}

export type Line = Span[];

export type Theme = "dark" | "light";

type Rgb = readonly [number, number, number];

const hex = (value: string): Rgb => [0, 2, 4].map((at) => parseInt(value.slice(at, at + 2), 16)) as unknown as Rgb;

/**
 * Charcoal, warm ivory and eucalyptus. The accent marks the prompt, focus and links;
 * green and red are kept for diffs, and red for failures.
 */
const PALETTES: Record<Theme, Record<Colour, string>> = {
  dark: {
    ground: "0c1110", panel: "151e1b", raised: "202c28", selected: "324840", line: "485e55",
    ink: "eeeae0", soft: "b8c2b8", faint: "93a49b",
    blue: "8bcbb3", sky: "d6dfb4", deep: "69b39f", onBlue: "0c1713",
    green: "afda8e", red: "f29b88", added: "193424", removed: "402321",
  },
  light: {
    ground: "ffffff", panel: "f5f5f7", raised: "e8e8ed", selected: "d2d2d7", line: "d2d2d7",
    ink: "1d1d1f", soft: "6e6e73", faint: "86868b",
    blue: "0066cc", sky: "2997ff", deep: "0066cc", onBlue: "ffffff",
    green: "1a7f37", red: "d70015", added: "e3f4e7", removed: "fde7e7",
  },
};

const RGB = Object.fromEntries(Object.entries(PALETTES).map(([theme, colours]) =>
  [theme, Object.fromEntries(Object.entries(colours).map(([name, value]) => [name, hex(value)]))])) as Record<Theme, Record<Colour, Rgb>>;

/** Evenly spaced shades from one colour to another, one per cell. */
export const shades = (from: Colour, to: Colour, count: number): Shade[] =>
  Array.from({ length: count }, (_, index) => ({ mix: [from, to], at: count < 2 ? 0 : index / (count - 1) }));

/** Text whose colour runs from one end to the other. */
export const gradient = (text: string, from: Colour, to: Colour, style: Style = {}): Span[] => {
  const parts = graphemes(text);
  const steps = shades(from, to, parts.length);
  return parts.map((part, index) => ({ ...style, text: part, fg: steps[index] as Shade }));
};

/** A bar of `columns` cells, the done part drawn in blue shades. */
export function progressBar(ratio: number, columns: number): Line {
  const done = Math.round(Math.max(0, Math.min(1, ratio)) * columns);
  const steps = shades("sky", "deep", Math.max(2, columns));
  return [
    ...Array.from({ length: done }, (_, index) => span("━", { fg: steps[index] as Shade })),
    span("─".repeat(columns - done), { fg: "line" }),
  ];
}

export type ColourDepth = "none" | "256" | "full";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export const graphemes = (text: string): string[] => Array.from(segmenter.segment(text), ({ segment }) => segment);

export const width = (text: string): number => (/^[\x20-\x7e]*$/.test(text) ? text.length : stringWidth(text));

/**
 * Model and file text could otherwise move the cursor or hide characters, and
 * so disguise what's being approved.
 */
const EMOJI = String.raw`[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{1f1e6}-\u{1f1ff}]`;
const afterEmoji = new RegExp(`${EMOJI}\\ufe0f?$`, "u");
const beforeEmoji = new RegExp(`^${EMOJI}`, "u");

// Controls plus invisible format characters (bidi, joiners, soft hyphen, tag characters) that can hide text.
// A joiner or variation selector stays only where it holds an emoji together.
export const clean = (text: string): string =>
  stripVTControlCharacters(text)
    .replaceAll("\r\n", "\n")
    .replaceAll("\t", "  ")
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\xad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufe0f\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu, (char, at: number, whole: string) => {
      if (char === "\u200d" || char === "\ufe0f") {
        const before = whole.slice(Math.max(0, at - 4), at);
        const after = whole.slice(at + 1, at + 3);
        if (afterEmoji.test(before) && (char === "\ufe0f" || beforeEmoji.test(after))) return char;
      }
      return "�";
    });

export const span = (text: string, style: Style = {}): Span => ({ text, ...style });

interface Cell {
  text: string;
  cells: number;
  from: Span;
}

const toCells = (line: Line): Cell[] =>
  line.flatMap((from) => graphemes(from.text).map((text) => ({ text, cells: width(text), from })));

function toLine(cells: readonly Cell[]): Line {
  const line: Line = [];
  let last: Span | undefined;
  for (const { text, from } of cells) {
    if (from === last) (line.at(-1) as Span).text += text;
    else line.push({ ...from, text });
    last = from;
  }
  return line;
}

export const lineWidth = (line: Line): number => line.reduce((sum, { text }) => sum + width(text), 0);

/** Breaks a line at spaces where it can, and mid-word where it can't. */
export function wrap(line: Line, columns: number): Line[] {
  const cells = toCells(line);
  const lines: Line[] = [];
  let start = 0;
  while (start < cells.length) {
    let end = start;
    let used = 0;
    let space = -1;
    while (end < cells.length) {
      const cell = cells[end] as Cell;
      if (used + cell.cells > columns && end > start) break;
      if (cell.text === " ") space = end;
      used += cell.cells;
      end += 1;
    }
    if (end < cells.length && cells[end]?.text !== " " && space > start) end = space;
    lines.push(toLine(cells.slice(start, end)));
    start = cells[end]?.text === " " && end < cells.length ? end + 1 : end;
  }
  return lines.length > 0 ? lines : [[]];
}

/** Makes a line exactly this wide, shortening or padding it. */
export function fit(line: Line, columns: number, background: Style = {}): Line {
  const withBackground = line.map((part) => ({ ...background, ...part }));
  const total = lineWidth(withBackground);
  if (total <= columns) return [...withBackground, span(" ".repeat(columns - total), background)];
  const kept = cut(withBackground, 0, columns - 1);
  return [...kept, span("…", { ...background, fg: "faint", dim: true }), span(" ".repeat(Math.max(0, columns - 1 - lineWidth(kept))), background)];
}

/** The part of a line between two columns. A wide character split by an edge becomes a space. */
export function cut(line: Line, from: number, to: number): Line {
  const cells: Cell[] = [];
  let at = 0;
  for (const cell of toCells(line)) {
    const end = at + cell.cells;
    if (at >= from && end <= to) cells.push(cell);
    else if (end > from && at < to) cells.push({ text: " ", cells: 1, from: cell.from });
    at = end;
  }
  return toLine(cells);
}

/** Puts text at each end of a line, giving up the right side first when there's no room. */
export function spread(left: Line, right: Line, columns: number, background: Style = {}): Line {
  const gap = columns - lineWidth(left) - lineWidth(right);
  return gap >= 2 ? fit([...left, span(" ".repeat(gap)), ...right], columns, background) : fit(left, columns, background);
}

/** Lays one block of lines over another. */
export function overlay(base: Line[], top: Line[], x: number, y: number): Line[] {
  return base.map((line, row) => {
    const over = top[row - y];
    if (!over) return line;
    return [...cut(line, 0, x), ...over, ...cut(line, x + lineWidth(over), lineWidth(line))];
  });
}

function rgbOf(paint: Paint, theme: Theme): Rgb {
  if (typeof paint === "string") return RGB[theme][paint];
  const [from, to] = [RGB[theme][paint.mix[0]], RGB[theme][paint.mix[1]]];
  const at = Math.max(0, Math.min(1, paint.at));
  return from.map((value, index) => Math.round(value + ((to[index] as number) - value) * at)) as unknown as Rgb;
}

const CUBE = [0, 95, 135, 175, 215, 255];

/** The closest of the 256 colours: the 6x6x6 cube or the grey ramp. */
export function nearest256([r, g, b]: Rgb): number {
  const step = (value: number) => CUBE.reduce((best, level, index) => (Math.abs(level - value) < Math.abs((CUBE[best] as number) - value) ? index : best), 0);
  const [cr, cg, cb] = [step(r), step(g), step(b)];
  const cube: Rgb = [CUBE[cr] as number, CUBE[cg] as number, CUBE[cb] as number];
  const grey = Math.max(0, Math.min(23, Math.round(((r + g + b) / 3 - 8) / 10)));
  const level = 8 + grey * 10;
  const distance = (c: Rgb) => (c[0] - r) ** 2 + (c[1] - g) ** 2 + (c[2] - b) ** 2;
  return distance([level, level, level]) < distance(cube) ? 232 + grey : 16 + 36 * cr + 6 * cg + cb;
}

function colourCode(paint: Paint, layer: 38 | 48, depth: ColourDepth, theme: Theme): string {
  const rgb = rgbOf(paint, theme);
  return depth === "full" ? `${layer};2;${rgb.join(";")}` : `${layer};5;${nearest256(rgb)}`;
}

export function paint(line: Line, depth: ColourDepth, theme: Theme = "dark"): string {
  return line.map(({ text, fg, bg, bold, dim }) => {
    if (text === "") return "";
    const codes = [
      ...(bold ? ["1"] : []),
      // Without colour, dim is the only way to keep quiet text quiet.
      ...(dim && depth === "none" ? ["2"] : []),
      ...(depth === "none" ? [] : [colourCode(fg ?? "ink", 38, depth, theme), colourCode(bg ?? "ground", 48, depth, theme)]),
    ];
    return `\x1b[0${codes.map((code) => `;${code}`).join("")}m${text}`;
  }).join("") + "\x1b[0m";
}

/** Headings, bold, code and lists. Enough of Markdown for what models write. */
export function markdown(text: string): Line[] {
  const lines: Line[] = [];
  let inCode = false;
  for (const raw of text.split("\n")) {
    if (/^\s*```/.test(raw)) {
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      lines.push([span(`  ${raw}`, { fg: "soft" })]);
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(raw);
    if (heading) {
      lines.push([span((heading[1] as string).replaceAll("**", ""), { bold: true })]);
      continue;
    }
    const line: Line = [];
    let rest = raw.replace(/^(\s*)[-*]\s+/, "$1• ");
    for (let match = /\*\*(.+?)\*\*|`([^`]+)`/.exec(rest); match; match = /\*\*(.+?)\*\*|`([^`]+)`/.exec(rest)) {
      line.push(span(rest.slice(0, match.index)));
      line.push(match[1] === undefined ? span(match[2] as string, { bg: "raised" }) : span(match[1], { bold: true }));
      rest = rest.slice(match.index + match[0].length);
    }
    lines.push([...line, span(rest)]);
  }
  return lines;
}
