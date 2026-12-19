/** Styled text measured in terminal cells. Everything on screen is built from these lines. */
import { stripVTControlCharacters } from "node:util";
import stringWidth from "string-width";

export type Colour =
  | "ground" | "panel" | "raised" | "selected" | "ink" | "soft" | "faint"
  | "yellow" | "red" | "blue" | "green" | "added" | "removed";

export interface Style {
  fg?: Colour;
  bg?: Colour;
  bold?: boolean;
}

export interface Span extends Style {
  text: string;
}

export type Line = Span[];

/** Bottle green and the signal colours of the SPECIALISE website. */
const RGB: Record<Colour, readonly [number, number, number]> = {
  ground: [13, 33, 29], panel: [20, 46, 40], raised: [28, 60, 53], selected: [46, 88, 78],
  ink: [238, 244, 239], soft: [163, 188, 179], faint: [112, 143, 133],
  yellow: [255, 198, 41], red: [255, 128, 108], blue: [143, 184, 255], green: [132, 214, 158],
  added: [24, 70, 46], removed: [84, 40, 38],
};

export type ColourDepth = "none" | "256" | "full";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export const graphemes = (text: string): string[] => Array.from(segmenter.segment(text), ({ segment }) => segment);

export const width = (text: string): number => (/^[\x20-\x7e]*$/.test(text) ? text.length : stringWidth(text));

/**
 * Model and file text could otherwise move the cursor or hide characters, and
 * so disguise what's being approved.
 */
export const clean = (text: string): string =>
  stripVTControlCharacters(text)
    .replaceAll("\r\n", "\n")
    .replaceAll("\t", "  ")
    .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, "�");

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
  return [...kept, span("…", { ...background, fg: "faint" }), span(" ".repeat(Math.max(0, columns - 1 - lineWidth(kept))), background)];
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

function colourCode(colour: Colour, layer: 38 | 48, depth: ColourDepth): string {
  const [r, g, b] = RGB[colour];
  if (depth === "full") return `${layer};2;${r};${g};${b}`;
  const level = (value: number) => (value < 48 ? 0 : value < 115 ? 1 : Math.floor((value - 35) / 40));
  // The 256-colour cube has no dark greens, so dark backgrounds use its greys.
  const index = r < 60 && g < 90 && b < 90 && colour !== "added"
    ? 232 + Math.round(((r + g + b) / 3 - 8) / 10)
    : 16 + 36 * level(r) + 6 * level(g) + level(b);
  return `${layer};5;${index}`;
}

export function paint(line: Line, depth: ColourDepth): string {
  return line.map(({ text, fg, bg, bold }) => {
    if (text === "") return "";
    const codes = [
      ...(bold ? ["1"] : []),
      ...(depth === "none" ? [] : [colourCode(fg ?? "ink", 38, depth), colourCode(bg ?? "ground", 48, depth)]),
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
      lines.push([span(`  ${raw}`, { fg: "blue" })]);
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
      line.push(match[1] === undefined ? span(match[2] as string, { fg: "blue" }) : span(match[1], { bold: true }));
      rest = rest.slice(match.index + match[0].length);
    }
    lines.push([...line, span(rest)]);
  }
  return lines;
}
