import { z } from "zod";
import type { Checkpoints } from "../checkpoints.ts";
import type { ProposedAction } from "../events.ts";
import type { ToolSpec } from "../provider.ts";
import type { Workspace } from "../workspace.ts";

export interface ToolEnvironment {
  workspace: Workspace;
  checkpoints: Checkpoints;
  callId: string;
}

/**
 * A tool call that has been checked and described but not run. The engine asks
 * for permission using `proposal`, and only then calls `execute`.
 */
export interface PreparedCall {
  proposal: ProposedAction;
  execute(runId: string, signal: AbortSignal): Promise<string>;
}

export interface Tool {
  spec: ToolSpec;
  /** Must not change anything. Throws if the input is invalid. */
  prepare(input: unknown, env: ToolEnvironment): Promise<PreparedCall>;
}

export function defineTool<S extends z.ZodObject>(definition: {
  name: string;
  description: string;
  input: S;
  prepare(input: z.infer<S>, env: ToolEnvironment): Promise<PreparedCall>;
}): Tool {
  const schema = definition.input.strict();
  const { $schema: _ignored, ...inputSchema } = z.toJSONSchema(schema, { io: "input" });
  return {
    spec: { name: definition.name, description: definition.description, inputSchema },
    async prepare(input, env) {
      const parsed = schema.safeParse(input);
      if (!parsed.success) throw new Error(`Invalid input.\n${z.prettifyError(parsed.error)}`);
      return definition.prepare(parsed.data as z.infer<S>, env);
    },
  };
}

/** Keeps the start and end, where commands usually say what matters. */
export function clip(text: string, max = 30_000): string {
  if (text.length <= max) return text;
  const half = Math.floor(max / 2);
  return `${text.slice(0, half)}\n\n[${text.length - half * 2} characters left out]\n\n${text.slice(-half)}`;
}
