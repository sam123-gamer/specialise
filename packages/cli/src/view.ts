/** Turns the app's state into a screenful of lines. Nothing here changes any state. */
import { homedir } from "node:os";
import type { EngineState, ProposedAction } from "@specialise/engine";
import type { Editor } from "./editor.ts";
import type { Frame } from "./screen.ts";
import {
  clean, cut, fit, lineWidth, markdown, overlay, span, spread, width, wrap,
  type Colour, type Line, type Style,
} from "./text.ts";

export type Item =
  | { type: "user"; text: string }
  | { type: "assistant"; text: string }
  | { type: "note"; text: string; tone: "info" | "good" | "bad" }
  | { type: "tool"; callId: string; name: string; proposal?: ProposedAction; output?: string; isError?: boolean };

export interface Option {
  label: string;
  section?: string;
  /** Shown at the right. */
  tag?: string;
  /** Shown under the list while this one is selected. */
  detail?: string;
  pick(): void;
}

export type Dialog =
  | {
      kind: "list";
      title: string;
      options: Option[];
      index: number;
      query: Editor;
      placeholder: string;
      /** Shown instead of the options while they load. */
      loading?: string;
      error?: string;
      /** Lets the user pick something that isn't listed. */
      custom?(text: string): Option;
    }
  | {
      kind: "input";
      title: string;
      help: string;
      value: Editor;
      secret: boolean;
      error?: string;
      submit(text: string): void;
    }
  | { kind: "progress"; title: string; status: string; ratio: number | null }
  | { kind: "help" };

export interface Approval {
  proposal: ProposedAction;
  choice: 0 | 1 | 2;
  scroll: number;
}

export interface State {
  folder: string;
  provider: string | null;
  model: string | null;
  items: Item[];
  composer: Editor;
  /** Rows scrolled up from the newest. */
  scroll: number;
  expanded: boolean;
  busy: boolean;
  engine: EngineState;
  /** Seconds the current task has been running. */
  elapsed: number;
  tick: number;
  approval: Approval | null;
  dialog: Dialog | null;
  /** A short message in the bottom row. */
  hint: string | null;
}

export interface View {
  frame: Frame;
  maxScroll: number;
  maxPreview: number;
}

const WORDMARK = [
  "█▀▀ █▀█ █▀▀ █▀▀ █ ▄▀█ █   █ █▀▀ █▀▀",
  "▀▀█ █▀▀ █▀▀ █   █ █▀█ █   █ ▀▀█ █▀▀",
  "▀▀▀ ▀   ▀▀▀ ▀▀▀ ▀ ▀ ▀ ▀▀▀ ▀ ▀▀▀ ▀▀▀",
];
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const MARGIN = 2;
/** What the engine tells the model when the user says no. */
const DENIED = "The user denied this.";
const CHOICES = ["Allow once", "Allow this every time", "Don't allow"] as const;

const shortFolder = (folder: string): string => {
  const home = homedir();
  return folder === home || folder.startsWith(`${home}/`) ? `~${folder.slice(home.length)}` : folder;
};

const blank = (columns: number, style: Style = {}): Line => fit([], columns, style);

const diffStyle = (line: string): Style =>
  line.startsWith("+") ? { bg: "added" } : line.startsWith("-") ? { bg: "removed" } : { fg: "soft" };

/** A line with a coloured bar at its left, filling the width. */
const barred = (line: Line, columns: number, bar: Colour, background: Style): Line =>
  [span("▌", { fg: bar, bg: background.bg ?? "ground" }), ...fit([span(" "), ...line], columns - 1, background)];

export function filterOptions(dialog: Extract<Dialog, { kind: "list" }>): Option[] {
  const typed = dialog.query.text.trim();
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = dialog.options.filter(({ label, section = "", tag = "" }) => {
    const text = `${label} ${section} ${tag}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const exact = dialog.options.some(({ label }) => label === typed);
  return dialog.custom && typed !== "" && !exact ? [...matches, dialog.custom(typed)] : matches;
}

function toolLines(item: Extract<Item, { type: "tool" }>, columns: number, expanded: boolean): Line[] {
  const { proposal, output, isError, name } = item;
  const verb = proposal ? { read: "Read", edit: "Edit", shell: "Run", agent: "Sub-agent", connector: "Use", deploy: "Deploy", dns: "Draft DNS" }[proposal.action] : name;
  const running = output === undefined;
  const mark = running ? span("•", { fg: "yellow" }) : isError ? span("✕", { fg: "red" }) : span("✓", { fg: "green" });
  const [first = "", ...more] = clean(proposal?.target ?? "").split("\n");
  const target = first === "." ? "the project folder" : first;
  const lines: Line[] = [fit([
    span("  "), mark, span(` ${clean(verb)} `, { fg: "soft" }), span(target), ...(more.length > 0 ? [span(" …", { fg: "faint" })] : []),
  ], columns)];
  const body = isError || proposal?.action === "shell" ? output : proposal?.action === "edit" ? proposal.preview : undefined;
  if (running || !body) return lines;
  if (isError && body === DENIED) return [...lines, fit([span("    You didn't allow this.", { fg: "soft" })], columns)];
  const rows = clean(body).trimEnd().split("\n").flatMap((row) =>
    wrap([span(row, proposal?.action === "edit" && !isError ? diffStyle(row) : { fg: isError ? "red" : "faint" })], columns - 6));
  const limit = expanded ? Infinity : 8;
  // The end of a command's output usually says how it went. A change reads from its start.
  const shown = proposal?.action === "shell" ? rows.slice(-Math.min(limit, rows.length)) : rows.slice(0, limit);
  const left = rows.length - shown.length;
  const count: Line[] = left > 0 ? [fit([span(`    ${left} more ${left === 1 ? "line" : "lines"}, Ctrl+E to show`, { fg: "faint" })], columns)] : [];
  const body_ = shown.map((row) => fit([span("    "), ...fit(row, columns - 6, row[0]?.bg ? { bg: row[0].bg } : {})], columns));
  return proposal?.action === "shell" ? [...lines, ...count, ...body_] : [...lines, ...body_, ...count];
}

function itemLines(item: Item, columns: number, expanded: boolean): Line[] {
  switch (item.type) {
    case "user":
      return clean(item.text).split("\n")
        .flatMap((row) => wrap([span(row)], columns - 3))
        .map((row) => barred(row, columns, "yellow", { bg: "panel" }));
    case "assistant":
      return markdown(clean(item.text).trim()).flatMap((line) => wrap(line, columns - 2)).map((line) => fit([span("  "), ...line], columns));
    case "tool":
      return toolLines(item, columns, expanded);
    case "note": {
      const fg = ({ info: "soft", good: "green", bad: "red" } as const)[item.tone];
      return clean(item.text).split("\n").flatMap((row) => wrap([span(row, { fg })], columns - 2)).map((line) => fit([span("  "), ...line], columns));
    }
  }
}

/** Finished items don't change, so their lines are kept until the width does. */
const cache = new WeakMap<Item, { key: string; lines: Line[] }>();

function transcript(items: readonly Item[], columns: number, expanded: boolean): Line[] {
  const lines: Line[] = [];
  // Some models send a few blank lines before using a tool.
  items.filter((item) => item.type !== "assistant" || item.text.trim() !== "").forEach((item, index, shown) => {
    const size = item.type === "tool" ? `${item.output?.length}/${item.proposal?.target}` : item.text.length;
    const key = `${columns}/${expanded}/${size}`;
    let known = cache.get(item);
    if (known?.key !== key) cache.set(item, (known = { key, lines: itemLines(item, columns, expanded) }));
    const previous = shown[index - 1];
    if (previous && !(previous.type === "tool" && item.type === "tool")) lines.push(blank(columns));
    for (const line of (known as { lines: Line[] }).lines) lines.push(line);
  });
  return lines;
}

function welcome({ provider }: State, columns: number, rows: number): Line[] {
  const start = provider === null
    ? ["Pick a model to get started.", "Press Enter to see free and local ones."]
    : ["Describe a change, a bug or a question.", "You approve every edit and command before it happens."];
  const mark = columns >= width(WORDMARK[0] as string) + 4 ? WORDMARK : ["SPECIALISE"];
  const block: Line[] = [
    ...mark.map((row) => [span(row, { fg: "yellow" })]),
    [],
    ...start.flatMap((text, index) => wrap([span(text, index === 0 ? {} : { fg: "soft" })], columns - 4)),
  ];
  const top = Math.max(0, Math.floor((rows - block.length) / 2));
  return Array.from({ length: rows }, (_, row) => {
    const line = block[row - top] ?? [];
    return fit([span(" ".repeat(Math.max(0, Math.floor((columns - lineWidth(line)) / 2)))), ...line], columns);
  });
}

function composer(state: State, columns: number, maxRows: number): { lines: Line[]; cursor: { row: number; column: number } } {
  const style: Style = { bg: "panel" };
  const { rows, row, column } = state.composer.layout(columns - 4);
  const visible = Math.min(rows.length, maxRows);
  const first = Math.min(Math.max(0, row - visible + 1), rows.length - visible);
  const placeholder = state.provider === null ? "Press Enter to pick a model"
    : state.busy ? "Add guidance while it works" : "What should it do?";
  const content = state.composer.text === ""
    ? [[span(placeholder, { fg: "faint" })]]
    : rows.slice(first, first + visible).map((text) => [span(text)]);
  return {
    lines: [[], ...content, []].map((line) => barred(line, columns, state.busy ? "blue" : "yellow", style)),
    cursor: { row: row - first + 1, column: column + 2 },
  };
}

function approvalPanel({ proposal, choice, scroll }: Approval, columns: number, maxRows: number): { lines: Line[]; maxPreview: number } {
  const style: Style = { bg: "raised" };
  const target = clean(proposal.target);
  const question = {
    read: `Let it read ${target}?`, edit: `Let it change ${target}?`, shell: "Let it run this command?",
    agent: `Let it start a sub-agent for ${target}?`, connector: `Let it use ${target}?`,
    deploy: `Let it deploy ${target}?`, dns: `Let it draft DNS changes for ${target}?`,
  }[proposal.action];
  const inside = columns - 4;
  const preview = proposal.action === "read" ? [] : clean(proposal.preview).split("\n").flatMap((row) => {
    const tone: Style = proposal.action === "edit" ? { ...style, ...diffStyle(row) } : { bg: "ground" };
    return wrap([span(row, tone)], inside).map((line) => fit(line, inside, tone));
  });
  const warning = proposal.action === "shell" ? "Undo can't reverse what a command does." : null;
  const title = wrap([span(question, { bold: true })], inside);
  const room = Math.max(1, maxRows - title.length - 5 - (warning ? 1 : 0));
  const maxPreview = Math.max(0, preview.length - room);
  const at = Math.min(scroll, maxPreview);
  const buttons: Line = CHOICES.flatMap((label, index) => [
    span(` ${index === choice ? "›" : " "} ${label} `, index === choice ? { bg: "yellow", fg: "ground", bold: true } : { fg: "soft" }),
    span(" "),
  ]);
  const below = preview.length - at - room;
  const lines: Line[] = [
    [], ...title,
    ...preview.slice(at, at + room),
    ...(maxPreview > 0 ? [[span(below > 0 ? `${below} more below. Use ↓ to read it all.` : "End. Use ↑ to go back.", { fg: "yellow" })]] : []),
    ...(warning ? [[span(warning, { fg: "soft" })]] : []),
    [], buttons, [],
  ];
  return { lines: lines.map((line) => barred(line, columns, "red", style)), maxPreview };
}

function statusLine(state: State, columns: number): Line {
  if (state.hint) return fit([span("  "), span(clean(state.hint), { fg: "yellow" })], columns);
  const doing = { idle: "", thinking: "Thinking", awaiting_approval: "Waiting for you", running_tool: "Working", paused: "Paused" }[state.engine];
  const spinner = state.engine === "thinking" || state.engine === "running_tool" ? SPINNER[state.tick % SPINNER.length] as string : "•";
  const left: Line = state.busy
    ? [span(`  ${spinner} `, { fg: "yellow" }), span(`${doing} ${state.elapsed}s`, { fg: "soft" })]
    : [span("  "), span(state.scroll > 0 ? "Scrolled back. Press End for the newest." : "", { fg: "soft" })];
  const keys = state.approval ? [["←→", "choose"], ["Enter", "confirm"], ["Esc", "don't allow"]]
    : state.busy ? [["Esc", "stop"], ["Ctrl+P", "menu"]]
    : [["Ctrl+O", "model"], ["Ctrl+P", "menu"]];
  return spread(left, [...keys.flatMap(([key, use]) => [span(key as string, { fg: "ink" }), span(` ${use}   `, { fg: "faint" })])].map((part, index, all) =>
    index === all.length - 1 ? { ...part, text: part.text.trimEnd() + "  " } : part), columns);
}

const HELP: [string, string][] = [
  ["Enter", "Send. While it works, adds guidance"],
  ["Alt+Enter", "New line"],
  ["Esc", "Stop the task, or close a window"],
  ["Ctrl+O", "Change the model"],
  ["Ctrl+P or /", "Open the menu"],
  ["Ctrl+E", "Show or shorten long output"],
  ["↑ ↓, Page Up, Page Down", "Scroll"],
  ["Ctrl+C", "Stop, then quit"],
];

function dialogBox(dialog: Dialog, screenColumns: number, screenRows: number, tick: number): { lines: Line[]; cursor: Frame["cursor"] } {
  const columns = Math.min(84, screenColumns - 4);
  const inside = columns - 6;
  const style: Style = { bg: "raised" };
  const lines: Line[] = [];
  let cursor: Frame["cursor"] = null;
  const field = (text: string, at: number, placeholder: string) => {
    const from = Math.max(0, at - inside + 3);
    cursor = { row: lines.length + 1, column: 4 + at - from };
    const shown = text === "" ? [span(` ${placeholder}`, { fg: "faint" })] : [span(" "), ...cut([span(text)], from, from + inside - 2)];
    lines.push(fit(shown, inside, { bg: "ground" }));
  };
  const note = (text: string, fg: Colour) => lines.push(...wrap([span(clean(text), { fg })], inside));

  if (dialog.kind === "help") {
    lines.push([span("Keyboard shortcuts", { bold: true })], []);
    for (const [key, use] of HELP) lines.push([span(key.padEnd(26), { fg: "yellow" }), span(use)]);
    lines.push([], [span("Esc to close", { fg: "faint" })]);
  } else if (dialog.kind === "progress") {
    lines.push([span(dialog.title, { bold: true })], []);
    if (dialog.ratio === null) lines.push([span(`${SPINNER[tick % SPINNER.length]} `, { fg: "yellow" }), span(clean(dialog.status))]);
    else {
      const full = Math.round(dialog.ratio * inside);
      lines.push([span(clean(dialog.status))], [span("█".repeat(full), { fg: "yellow" }), span("░".repeat(inside - full), { fg: "faint" })]);
    }
    lines.push([], [span("Esc to cancel", { fg: "faint" })]);
  } else if (dialog.kind === "input") {
    lines.push([span(dialog.title, { bold: true })], []);
    const text = dialog.secret ? "•".repeat(dialog.value.layout(Infinity).rows[0]?.length ?? 0) : dialog.value.text;
    field(text, dialog.secret ? Math.min(width(text), dialog.value.layout(Infinity).column) : dialog.value.layout(Infinity).column, "Paste or type it here");
    lines.push([]);
    if (dialog.error) note(dialog.error, "red");
    for (const row of dialog.help.split("\n")) note(row, "soft");
    lines.push([], [span("Enter to save, Esc to go back", { fg: "faint" })]);
  } else {
    lines.push([span(dialog.title, { bold: true })], []);
    field(dialog.query.text, dialog.query.layout(Infinity).column, dialog.placeholder);
    lines.push([]);
    if (dialog.error) note(dialog.error, "red");
    const options = filterOptions(dialog);
    const selected = options[dialog.index];
    if (dialog.loading) lines.push([span(`${SPINNER[tick % SPINNER.length]} `, { fg: "yellow" }), span(dialog.loading)]);
    else if (options.length === 0) lines.push([span("Nothing matches that.", { fg: "soft" })]);
    else {
      const rows: Line[] = [];
      let selectedRow = 0;
      options.forEach((option, index) => {
        if (option.section && option.section !== options[index - 1]?.section) {
          if (index > 0) rows.push([]);
          rows.push([span(option.section, { fg: "yellow" })]);
        }
        const active = option === selected;
        if (active) selectedRow = rows.length;
        rows.push(spread(
          [span(active ? "› " : "  ", { fg: "yellow" }), span(clean(option.label), active ? { bold: true } : {})],
          option.tag ? [span(`${clean(option.tag)} `, { fg: "soft" })] : [],
          inside, active ? { bg: "selected" } : style,
        ));
      });
      const details = options.some((option) => option.detail) ? 3 : 0;
      const room = Math.max(3, screenRows - lines.length - details - 8);
      const from = Math.max(0, Math.min(selectedRow - Math.floor(room / 2), rows.length - room));
      // Show a section's name along with its first option.
      lines.push(...rows.slice(selectedRow === 1 ? 0 : from, (selectedRow === 1 ? 0 : from) + room));
      if (details > 0) {
        const detail = wrap([span(clean(selected?.detail ?? ""), { fg: "soft" })], inside).slice(0, 2);
        lines.push([], ...detail, ...Array.from({ length: 2 - detail.length }, () => []));
      }
    }
    lines.push([], [span("↑↓ to move, Enter to pick, Esc to go back", { fg: "faint" })]);
  }
  return { lines: [[], ...lines, []].map((line) => fit([span("   "), ...line], columns, style)), cursor };
}

export function render(state: State, columns: number, rows: number): View {
  const inner = columns - MARGIN * 2;
  const indent = (line: Line): Line => [span(" ".repeat(MARGIN)), ...line, span(" ".repeat(MARGIN))];
  const using: Line = state.model ? [span(clean(state.model)), span(`  ${state.provider}  `, { fg: "faint" })] : [];
  // The model matters more than the whole path, so the path gives way first.
  const path = clean(shortFolder(state.folder));
  const spare = columns - lineWidth(using) - width("  SPECIALISE  ") - 2;
  const shown = width(path) <= spare ? path : `…/${path.slice(path.lastIndexOf("/") + 1)}`;
  const header = spread(
    [span("  SPECIALISE", { fg: "yellow", bold: true }), ...(width(shown) <= spare ? [span(`  ${shown}`, { fg: "faint" })] : [])],
    using, columns, { bg: "panel" },
  );

  let maxPreview = 0;
  let bottom: Line[];
  let cursor: Frame["cursor"] = null;
  if (state.approval) {
    const panel = approvalPanel(state.approval, inner, Math.max(8, Math.floor(rows * 0.6)));
    bottom = panel.lines;
    maxPreview = panel.maxPreview;
  } else {
    const box = composer(state, inner, Math.max(1, Math.min(8, rows - 8)));
    bottom = box.lines;
    cursor = { row: box.cursor.row, column: box.cursor.column + MARGIN };
  }

  const room = Math.max(0, rows - bottom.length - 4);
  let middle: Line[];
  let maxScroll = 0;
  if (state.items.length === 0) middle = welcome(state, inner, room);
  else {
    const all = transcript(state.items, inner, state.expanded);
    maxScroll = Math.max(0, all.length - room);
    const end = all.length - Math.min(state.scroll, maxScroll);
    const shown = all.slice(Math.max(0, end - room), end);
    middle = [...shown, ...Array.from({ length: room - shown.length }, () => blank(inner))];
  }

  let lines = [
    header, blank(columns), ...middle.map(indent), blank(columns), ...bottom.map(indent), statusLine(state, columns),
  ].slice(0, rows);
  if (cursor) cursor.row += room + 3;

  if (state.dialog) {
    const box = dialogBox(state.dialog, columns, rows, state.tick);
    const x = Math.max(0, Math.floor((columns - lineWidth(box.lines[0] as Line)) / 2));
    const y = Math.max(0, Math.floor((rows - box.lines.length) / 2));
    lines = overlay(lines, box.lines, x, y);
    cursor = box.cursor && { row: box.cursor.row + y, column: box.cursor.column + x };
  }
  return { frame: { lines, cursor }, maxScroll, maxPreview };
}
