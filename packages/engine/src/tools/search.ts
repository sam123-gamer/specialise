import { matchesGlob } from "node:path";
import { stat } from "node:fs/promises";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import { defineTool } from "./tool.ts";

const MAX_RESULTS = 200;
const TIMEOUT_MS = 10_000;

export interface SearchRequest {
  root: string;
  paths: string[];
  pattern: string;
  ignoreCase: boolean;
  limit: number;
}

/** Runs apart from the engine, because some patterns never finish and must be killable. */
function search(request: SearchRequest, signal: AbortSignal): Promise<string[]> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./search-worker.ts", import.meta.url), { workerData: request });
    const finish = (settle: () => void) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      void worker.terminate();
      settle();
    };
    const onAbort = () => finish(() => reject(signal.reason));
    const timer = setTimeout(
      () => finish(() => reject(new Error("The search took too long. Use a simpler pattern or a smaller folder."))),
      TIMEOUT_MS,
    );
    signal.addEventListener("abort", onAbort, { once: true });
    worker.once("message", (found: string[]) => finish(() => resolve(found)));
    worker.once("error", (error) => finish(() => reject(error)));
  });
}

const note = (parts: (string | false)[]): string => {
  const kept = parts.filter((part) => part !== false);
  return kept.length > 0 ? `\n\n[${kept.join(" ")}]` : "";
};

export const findFilesTool = defineTool({
  name: "find_files",
  description: "List project files whose path matches a glob such as **/*.ts or src/**. Skips generated folders and files that may hold secrets.",
  input: z.object({ pattern: z.string().min(1) }),
  async prepare({ pattern }, { workspace }) {
    return {
      proposal: { action: "read", target: ".", preview: `Find files matching ${pattern}`, reversible: true },
      async execute(_runId, signal) {
        const { paths, truncated } = await workspace.files(await workspace.locate("."), signal);
        const found = paths.filter((path) => pattern === "**" || matchesGlob(path, pattern));
        if (found.length === 0) return `No files match.${note([truncated && "Not every file was checked."])}`;
        return found.slice(0, MAX_RESULTS).join("\n") + note([
          found.length > MAX_RESULTS && `${found.length - MAX_RESULTS} more matches not shown.`,
          truncated && "Not every file was checked.",
        ]);
      },
    };
  },
});

export const searchTool = defineTool({
  name: "search_text",
  description: "Search file contents with a JavaScript regular expression, one line at a time. Returns path:line: text. Skips generated folders and files that may hold secrets.",
  input: z.object({
    pattern: z.string().min(1),
    path: z.string().min(1).optional().describe("A file or folder to search. Defaults to the whole project"),
    ignore_case: z.boolean().optional(),
  }),
  async prepare({ pattern, path = ".", ignore_case = false }, { workspace }) {
    new RegExp(pattern);
    const from = await workspace.locate(path);
    return {
      proposal: { action: "read", target: from.shown, preview: `Search ${from.shown} for ${pattern}`, reversible: true },
      async execute(_runId, signal) {
        const single = (await stat(from.absolute)).isFile();
        const { paths, truncated } = single
          ? { paths: [from.shown], truncated: false }
          : await workspace.files(from, signal);
        const found = await search(
          { root: workspace.root, paths, pattern, ignoreCase: ignore_case, limit: MAX_RESULTS + 1 },
          signal,
        );
        if (found.length === 0) return `No matches.${note([truncated && "Not every file was checked."])}`;
        return found.slice(0, MAX_RESULTS).join("\n") + note([
          found.length > MAX_RESULTS && "More matches not shown.",
          truncated && "Not every file was checked.",
        ]);
      },
    };
  },
});
