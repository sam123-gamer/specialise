import { stat } from "node:fs/promises";
import { z } from "zod";
import { hash, readIfPresent } from "../checkpoints.ts";
import { defineTool } from "./tool.ts";

const MAX_LINES = 2000;
/** Characters returned by one read, and in one line of it. */
const MAX_OUTPUT = 60_000;
const MAX_LINE = 2_000;
/** Larger files aren't loaded at all. */
const MAX_BYTES = 2 * 1024 * 1024;

function decode(data: Buffer, shown: string): string {
  try {
    // Keeps a byte order mark, so editing a file doesn't silently remove it.
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    throw new Error(`${shown} isn't a text file.`);
  }
}

/** Files with more differing lines than this are shown as one block, to stay quick. */
const MAX_COMPARED = 4_000_000;

/** The changed lines in full, so an approval never hides part of an edit. */
export function describeChange(before: string, after: string): string {
  const old = before === "" ? [] : before.split("\n");
  const next = after === "" ? [] : after.split("\n");
  let start = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start += 1;
  let end = 0;
  while (
    end < old.length - start && end < next.length - start &&
    old[old.length - 1 - end] === next[next.length - 1 - end]
  ) end += 1;
  const a = old.slice(start, old.length - end);
  const b = next.slice(start, next.length - end);
  const width = b.length + 1;
  // common[i * width + j] is how many lines a[i..] and b[j..] share, in order.
  const common = a.length * b.length <= MAX_COMPARED ? new Uint32Array((a.length + 1) * width) : null;
  if (common) {
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        common[i * width + j] = a[i] === b[j]
          ? (common[(i + 1) * width + j + 1] as number) + 1
          : Math.max(common[(i + 1) * width + j] as number, common[i * width + j + 1] as number);
      }
    }
  }
  const rows: string[] = [];
  let inside = false;
  for (let i = 0, j = 0; i < a.length || j < b.length;) {
    if (common && i < a.length && j < b.length && a[i] === b[j]) {
      inside = false;
      i += 1;
      j += 1;
      continue;
    }
    if (!inside) rows.push(`@@ line ${start + i + 1} @@`);
    inside = true;
    const removing = i < a.length && (j >= b.length || !common || (common[(i + 1) * width + j] as number) >= (common[i * width + j + 1] as number));
    if (removing) rows.push(`-${a[i++]}`);
    else rows.push(`+${b[j++]}`);
  }
  return rows.join("\n");
}

export const readFileTool = defineTool({
  name: "read_file",
  description: `Read a text file in the project. Returns numbered lines, up to ${MAX_LINES} at a time. Use start_line to continue a long file. The numbers aren't part of the file.`,
  input: z.object({
    path: z.string().min(1).describe("Path relative to the project folder"),
    start_line: z.int().min(1).optional(),
  }),
  async prepare({ path, start_line = 1 }, { workspace }) {
    const file = await workspace.locate(path);
    return {
      proposal: { action: "read", target: file.shown, preview: `Read ${file.shown}`, reversible: true },
      async execute() {
        const bytes = await stat(file.absolute).then((found) => found.size, () => 0);
        if (bytes > MAX_BYTES) {
          throw new Error(`${file.shown} is ${(bytes / 1024 / 1024).toFixed(1)} MB, too large to read (the limit is 2 MB). Find lines with the search tool, or print a range with run_command, such as sed -n '1,200p'.`);
        }
        const data = await readIfPresent(file.absolute);
        if (data === null) throw new Error(`${file.shown} doesn't exist.`);
        if (data.length === 0) return "(empty file)";
        const lines = decode(data, file.shown).split("\n");
        if (start_line > lines.length) throw new Error(`${file.shown} has only ${lines.length} lines.`);
        const part = lines.slice(start_line - 1, start_line - 1 + MAX_LINES);
        let size = 0;
        const shown: string[] = [];
        for (const [i, line] of part.entries()) {
          const row = `${start_line + i}\t${line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)} [line cut]` : line}`;
          if (size + row.length > MAX_OUTPUT && shown.length > 0) break;
          shown.push(row);
          size += row.length + 1;
        }
        const next = start_line + shown.length;
        const more = next <= lines.length
          ? `\n\n[Cut here: ${lines.length - next + 1} more lines, starting at ${next}]`
          : "";
        return shown.join("\n") + more;
      },
    };
  },
});

export const editFileTool = defineTool({
  name: "edit_file",
  description: "Replace text in an existing file. old_text must match exactly, including spaces, and appear once unless replace_all is set. Include nearby lines to make it unique. Read the file first.",
  input: z.object({
    path: z.string().min(1),
    old_text: z.string().min(1),
    new_text: z.string(),
    replace_all: z.boolean().optional().describe("Change every place old_text appears, such as when renaming"),
  }),
  async prepare({ path, old_text, new_text, replace_all = false }, { workspace, checkpoints }) {
    const file = await workspace.locate(path);
    const data = await readIfPresent(file.absolute);
    if (data === null) throw new Error(`${file.shown} doesn't exist. Use write_file to create it.`);
    const before = decode(data, file.shown);
    const at = before.indexOf(old_text);
    if (at === -1) throw new Error(`old_text wasn't found in ${file.shown}. Read the file and copy it exactly.`);
    if (!replace_all && before.indexOf(old_text, at + 1) !== -1) {
      throw new Error(`old_text appears more than once in ${file.shown}. Include more surrounding lines, or set replace_all.`);
    }
    const after = replace_all
      ? before.split(old_text).join(new_text)
      : before.slice(0, at) + new_text + before.slice(at + old_text.length);
    if (after === before) throw new Error("new_text is the same as old_text.");
    return {
      proposal: { action: "edit", target: file.shown, preview: describeChange(before, after), reversible: true },
      async execute(runId) {
        await checkpoints.write(runId, await workspace.locate(path), hash(data), Buffer.from(after));
        return `Edited ${file.shown}.`;
      },
    };
  },
});

export const writeFileTool = defineTool({
  name: "write_file",
  description: "Create a file, or replace all of an existing one. Prefer edit_file for changes to existing files.",
  input: z.object({ path: z.string().min(1), content: z.string() }),
  async prepare({ path, content }, { workspace, checkpoints }) {
    const file = await workspace.locate(path);
    const data = await readIfPresent(file.absolute);
    const before = data === null ? "" : decode(data, file.shown);
    if (data !== null && before === content) throw new Error(`${file.shown} already has this content.`);
    return {
      proposal: {
        action: "edit",
        target: file.shown,
        preview: `${data === null ? "New file" : "Replace file"}\n${describeChange(before, content)}`,
        reversible: true,
      },
      async execute(runId) {
        await checkpoints.write(runId, await workspace.locate(path), hash(data), Buffer.from(content));
        return `${data === null ? "Created" : "Replaced"} ${file.shown}.`;
      },
    };
  },
});
