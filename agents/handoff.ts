/** The contract between the orchestrator and every specialist. */

export interface Approval {
  action: string;
  target: string;
  /** Only the user can approve. Agents can't approve each other's actions. */
  approvedBy: "user";
}

export interface Criterion {
  id: string;
  /** An observable result, not an activity. */
  text: string;
}

export interface TaskBrief {
  id: string;
  to: string;
  objective: string;
  /** Facts, decisions and file references the specialist needs. */
  context: string[];
  owns: string[];
  /** Work or files assigned to someone else. */
  avoid: string[];
  criteria: Criterion[];
  approvals: Approval[];
  dependsOn: string[];
}

export interface CriterionResult {
  id: string;
  result: "met" | "unmet" | "unverified";
  evidence: string;
}

export interface ApprovalRequest {
  action: string;
  target: string;
  effect: string;
  reversible: boolean;
}

export interface Report {
  taskId: string;
  from: string;
  status: "done" | "partial" | "blocked" | "declined";
  summary: string;
  criteria: CriterionResult[];
  changes: string[];
  assumptions: string[];
  risks: string[];
  blockers: { what: string; needs: string }[];
  escalations: { to: string; reason: string }[];
  approvalsNeeded: ApprovalRequest[];
}

const STATUSES: readonly unknown[] = ["done", "partial", "blocked", "declined"];
const RESULTS: readonly unknown[] = ["met", "unmet", "unverified"];
const LISTS = [
  "criteria", "changes", "assumptions", "risks",
  "blockers", "escalations", "approvalsNeeded",
] as const;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/**
 * Lists every reason a report can't be accepted. An empty list means it's valid.
 * This checks that claims are complete and consistent, not that they're true.
 */
export function reportProblems(value: unknown, brief: TaskBrief): string[] {
  if (!isRecord(value)) return ["report is not an object"];
  const problems: string[] = [];

  if (value.taskId !== brief.id) problems.push(`taskId should be ${brief.id}`);
  if (value.from !== brief.to) problems.push(`from should be ${brief.to}`);
  if (!isText(value.summary)) problems.push("summary is missing");
  if (!STATUSES.includes(value.status)) problems.push("status is not valid");

  const lists: Record<string, unknown[]> = {};
  for (const key of LISTS) {
    const list = value[key];
    if (Array.isArray(list)) lists[key] = list;
    else problems.push(`${key} must be a list`);
  }

  const requireText = (key: string, fields: string[]) => {
    for (const item of lists[key] ?? []) {
      for (const field of fields) {
        if (!isRecord(item) || !isText(item[field])) problems.push(`${key} entry needs ${field}`);
      }
    }
  };
  requireText("blockers", ["what", "needs"]);
  requireText("escalations", ["to", "reason"]);
  requireText("approvalsNeeded", ["action", "target", "effect"]);
  for (const item of lists.approvalsNeeded ?? []) {
    if (isRecord(item) && typeof item.reversible !== "boolean") {
      problems.push("approvalsNeeded entry must say whether it is reversible");
    }
  }
  for (const key of ["changes", "assumptions", "risks"]) {
    if ((lists[key] ?? []).some((item) => !isText(item))) problems.push(`${key} must contain only text`);
  }

  const expected = new Set(brief.criteria.map((c) => c.id));
  const seen = new Set<string>();
  for (const item of lists.criteria ?? []) {
    if (!isRecord(item) || !isText(item.id) || !RESULTS.includes(item.result)) {
      problems.push("criteria entry is not valid");
      continue;
    }
    if (!expected.has(item.id)) problems.push(`${item.id} is not in the brief`);
    if (seen.has(item.id)) problems.push(`${item.id} is reported twice`);
    seen.add(item.id);
    if (item.result === "met" && !isText(item.evidence)) problems.push(`${item.id} is met without evidence`);
    if (value.status === "done" && item.result !== "met") problems.push(`done, but ${item.id} is not met`);
  }

  if (value.status === "done" || value.status === "partial") {
    for (const id of expected) if (!seen.has(id)) problems.push(`${id} is not reported`);
  }
  const stopped = (lists.blockers?.length ?? 0) + (lists.approvalsNeeded?.length ?? 0);
  if (value.status === "blocked" && stopped === 0) {
    problems.push("blocked needs a blocker or an approval request");
  }
  if (value.status === "declined" && (lists.escalations?.length ?? 0) === 0) {
    problems.push("declined must say who should take the task");
  }
  return problems;
}
