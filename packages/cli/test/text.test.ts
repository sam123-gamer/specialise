import assert from "node:assert/strict";
import { test } from "node:test";
import { Editor } from "../src/editor.ts";
import { colourDepth, themeFromEnv, themeFromReply } from "../src/screen.ts";
import { clean, cut, fit, gradient, lineWidth, markdown, nearest256, overlay, paint, progressBar, span, spread, wrap } from "../src/text.ts";

const plain = (line: { text: string }[]) => line.map(({ text }) => text).join("");

test("lines are exactly as wide as asked, even with wide characters", () => {
  for (const text of ["", "short", "a much longer line than fits", "日本語のとても長いテキスト", "👩‍👩‍👧 family 👍🏽 ok", "é"]) {
    for (const columns of [5, 6, 7, 12, 40]) {
      assert.equal(lineWidth(fit([span(text)], columns)), columns, `${text} at ${columns}`);
      for (const line of wrap([span(text)], columns)) assert.ok(lineWidth(line) <= columns);
      for (const x of [0, 1, 2]) assert.equal(lineWidth(overlay([fit([span(text)], 12)], [[span("XY")]], x, 0)[0]!), 12);
    }
  }
  assert.equal(lineWidth(spread([span("left side")], [span("right side")], 12)), 12);
  assert.equal(plain(cut([span("abcdef")], 2, 4)), "cd");
});

test("wrapping keeps every word and breaks long ones", () => {
  assert.deepEqual(wrap([span("one two three")], 7).map(plain), ["one two", "three"]);
  assert.deepEqual(wrap([span("abcdefghij")], 4).map(plain), ["abcd", "efgh", "ij"]);
  assert.deepEqual(wrap([span("ab "), span("cd", { bold: true })], 3).map(plain), ["ab", "cd"]);
});

test("text can't control the terminal or hide itself", () => {
  const nasty = "safe\x1b[2J\x1b]0;title\x07\rrm -rf\b\b\u202eevil\u200b\u2066";
  const cleaned = clean(nasty);
  assert.ok(!/[\x00-\x09\x0b-\x1f\x7f-\x9f\u200b\u202a-\u202e\u2066-\u2069]/.test(cleaned));
  assert.match(cleaned, /rm -rf/);
  assert.equal(clean("a\tb\r\nc"), "a  b\nc");
  assert.equal(paint([span("hi", { fg: "red" })], "none"), "\x1b[0mhi\x1b[0m");
});

test("markdown keeps the words and drops the marks", () => {
  const lines = markdown("# Title\n- **bold** and `code`\n```js\nconst a = 1;\n```\n2 * 3 * 4");
  assert.deepEqual(lines.map(plain), ["Title", "• bold and code", "  const a = 1;", "2 * 3 * 4"]);
});

test("the editor moves by character, word and line", () => {
  const editor = new Editor();
  const press = (name: string, extra = {}) => editor.press({ name, text: "", ...extra });
  editor.insert("hello brave\nworld 👍🏽");
  press("backspace");
  assert.equal(editor.text, "hello brave\nworld ");
  assert.ok(editor.moveLine(-1));
  assert.ok(!editor.moveLine(-1));
  editor.press({ text: "!" });
  assert.equal(editor.text, "hello !brave\nworld ");
  press("w", { ctrl: true });
  assert.equal(editor.text, "brave\nworld ");
  press("end");
  editor.press({ text: "r" });
  assert.equal(editor.text, "braver\nworld ");
  assert.ok(editor.moveLine(1));
  press("u", { ctrl: true });
  assert.equal(editor.text, "braver\n");
  assert.ok(!editor.press({ name: "f5", text: "\x1b[15~" }));
});

test("the cursor is where the next character will go", () => {
  const editor = new Editor();
  editor.insert("abcd");
  assert.deepEqual(editor.layout(4), { rows: ["abcd", ""], row: 1, column: 0 });
  editor.text = "日本";
  assert.deepEqual(editor.layout(3), { rows: ["日", "本"], row: 1, column: 2 });
});

test("colours use the theme, in true colour, 256 colours or none", () => {
  const ink = [span("hi")];
  assert.equal(paint(ink, "full", "dark"), "\x1b[0;38;2;238;234;224;48;2;12;17;16mhi\x1b[0m");
  assert.equal(paint(ink, "full", "light"), "\x1b[0;38;2;29;29;31;48;2;255;255;255mhi\x1b[0m");
  assert.equal(paint([span("a", { fg: "blue" })], "full", "dark"), "\x1b[0;38;2;139;203;179;48;2;12;17;16ma\x1b[0m");
  assert.equal(paint([span("a", { fg: "blue" })], "full", "light"), "\x1b[0;38;2;0;102;204;48;2;255;255;255ma\x1b[0m");
  assert.equal(paint(ink, "256", "dark"), "\x1b[0;38;5;254;48;5;233mhi\x1b[0m");
  assert.equal(paint(ink, "256", "light"), "\x1b[0;38;5;234;48;5;231mhi\x1b[0m");
  assert.equal(nearest256([0, 102, 204]), 26);
  assert.equal(nearest256([134, 134, 139]), 102);
  // Without colour, quiet text is dim and nothing else is sent.
  assert.equal(paint([span("q", { fg: "faint", dim: true, bold: true })], "none"), "\x1b[0;1;2mq\x1b[0m");
});

test("gradients run from flax to eucalyptus, one shade per cell", () => {
  const brand = gradient("ABC", "sky", "deep");
  assert.deepEqual(brand.map(({ text }) => text), ["A", "B", "C"]);
  const painted = brand.map((part) => paint([part], "full", "dark"));
  assert.match(painted[0] as string, /38;2;214;223;180;/);
  assert.match(painted[1] as string, /38;2;160;201;170;/);
  assert.match(painted[2] as string, /38;2;105;179;159;/);
  const bar = progressBar(0.5, 10);
  assert.equal(lineWidth(bar), 10);
  assert.equal(bar.map(({ text }) => text).join(""), "━━━━━─────");
  assert.equal(new Set(bar.slice(0, 5).map((part) => JSON.stringify(part.fg))).size, 5);
  assert.equal(lineWidth(progressBar(2, 4)), 4);
  assert.equal(lineWidth(progressBar(-1, 4)), 4);
});

test("colour depth and light or dark follow the terminal", () => {
  assert.equal(colourDepth({ NO_COLOR: "1", COLORTERM: "truecolor" }), "none");
  assert.equal(colourDepth({ TERM: "dumb" }), "none");
  assert.equal(colourDepth({ COLORTERM: "truecolor", TERM: "xterm-256color" }), "full");
  assert.equal(colourDepth({ TERM: "xterm-256color", TERM_PROGRAM: "iTerm.app" }), "full");
  assert.equal(colourDepth({ TERM: "xterm-256color", TERM_PROGRAM: "Apple_Terminal" }), "256");
  assert.equal(themeFromReply("\x1b]11;rgb:ffff/ffff/ffff\x1b\\\x1b[?62;22c"), "light");
  assert.equal(themeFromReply("\x1b]11;rgb:1e1e/1e1e/1e1e\x07"), "dark");
  assert.equal(themeFromReply("\x1b[?62c"), null);
  assert.equal(themeFromEnv({ COLORFGBG: "0;15" }), "light");
  assert.equal(themeFromEnv({ COLORFGBG: "15;default;0" }), "dark");
  assert.equal(themeFromEnv({ COLORFGBG: "15;0", SPECIALISE_THEME: "light" }), "light");
  assert.equal(themeFromEnv({}), null);
});

test("clean hides invisible format characters but keeps emoji and accents", () => {
  assert.equal(clean("a\u{e0041}b\u061cc\u00add"), "a�b�c�d");
  assert.equal(clean("x\u200dy"), "x�y");
  assert.equal(clean("é 👍 ñ"), "é 👍 ñ");
});

test("clean keeps joined emoji whole and removes joiners elsewhere", () => {
  const family = "👨\u200d👩\u200d👧";
  const flag = "🇫🇷";
  const heart = "❤\ufe0f\u200d🔥";
  const hand = "👍🏽";
  assert.equal(clean(`${family} ${flag} ${heart} ${hand}`), `${family} ${flag} ${heart} ${hand}`);
  assert.equal(clean("a\u200db"), "a�b");
  assert.equal(clean("a\ufe0fb"), "a�b");
});
