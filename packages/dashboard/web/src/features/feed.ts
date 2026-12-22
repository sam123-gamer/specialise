/** Sorts the history into what the live feed can show. */
import type { Activity } from "../../../shared/types.ts";

export const FILTERS = [["all", "All"], ["agents", "Agents"], ["approvals", "Approvals"], ["deploys", "Deploys"]] as const;
export type Filter = (typeof FILTERS)[number][0];

const KINDS: Record<Exclude<Filter, "all">, readonly string[]> = {
  agents: ["task", "failure", "handoff", "terminal"],
  approvals: ["approval"],
  deploys: ["deploy"],
};

export const only = (filter: Filter, entries: readonly Activity[]): Activity[] =>
  entries.filter(({ kind }) => filter === "all" || KINDS[filter].includes(kind));
