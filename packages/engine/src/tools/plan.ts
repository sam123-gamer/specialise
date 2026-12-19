import { z } from "zod";
import { defineTool } from "./tool.ts";

const Step = z.object({
  text: z.string().min(1).max(200),
  status: z.enum(["pending", "active", "done"]),
});

export type PlanStep = z.infer<typeof Step>;

export const planTool = defineTool({
  name: "update_plan",
  description: "Show the user your plan and how far you've got. Send every step each time, with at most one active.",
  input: z.object({ steps: z.array(Step).min(1).max(20) }),
  async prepare({ steps }) {
    return {
      proposal: { action: "read", target: ".", preview: "Update the plan", reversible: true },
      async execute() {
        return `Plan updated: ${steps.filter((step) => step.status === "done").length} of ${steps.length} done.`;
      },
    };
  },
});
