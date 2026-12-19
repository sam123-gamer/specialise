import assert from "node:assert/strict";
import { test } from "node:test";
import { Editor } from "../src/editor.ts";
import { clean, cut, fit, lineWidth, markdown, overlay, paint, span, spread, wrap } from "../src/text.ts";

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
