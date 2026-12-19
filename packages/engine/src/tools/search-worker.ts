import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import type { SearchRequest } from "./search.ts";

const MAX_FILE_BYTES = 2_000_000;
const { root, paths, pattern, ignoreCase, limit } = workerData as SearchRequest;
const expression = new RegExp(pattern, ignoreCase ? "i" : "");
const found: string[] = [];

for (const path of paths) {
  if (found.length >= limit) break;
  let data: Buffer;
  try {
    if (statSync(join(root, path)).size > MAX_FILE_BYTES) continue;
    data = readFileSync(join(root, path));
  } catch {
    continue; // Removed or made unreadable since it was listed.
  }
  if (data.includes(0)) continue;
  for (const [index, line] of data.toString("utf8").split("\n").entries()) {
    if (!expression.test(line)) continue;
    found.push(`${path}:${index + 1}: ${line.trim().slice(0, 300)}`);
    if (found.length >= limit) break;
  }
}

parentPort?.postMessage(found);
