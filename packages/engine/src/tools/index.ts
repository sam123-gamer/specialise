import { editFileTool, readFileTool, writeFileTool } from "./files.ts";
import { planTool } from "./plan.ts";
import { findFilesTool, searchTool } from "./search.ts";
import { shellTool } from "./shell.ts";
import type { Tool } from "./tool.ts";

export const CODING_TOOLS: readonly Tool[] = [
  readFileTool, findFilesTool, searchTool, editFileTool, writeFileTool, shellTool, planTool,
];
