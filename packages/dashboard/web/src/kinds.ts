import type { Activity } from "../../shared/types.ts";
import type { IconName } from "./icons.tsx";

const KINDS: Record<string, [name: string, icon: IconName]> = {
  task: ["Task", "chat"], approval: ["Answer", "check"], failure: ["Failure", "close"], dns: ["DNS", "globe"], deploy: ["Deploy", "deploy"],
  connector: ["Connector", "plug"], provider: ["Model", "stack"], service: ["Service", "bolt"], rules: ["Rules", "shield"],
};

/** The word and icon for something in the history. */
export function kindOf({ kind, title }: Pick<Activity, "kind" | "title">): { name: string; icon: IconName } {
  const [name, icon] = KINDS[kind] ?? [kind, "clock"];
  return { name, icon: kind === "approval" && title.startsWith("Denied") ? "close" : icon };
}
