/**
 * Checks every agent against the framework.
 *   node agents/check.ts          report problems
 *   node agents/check.ts --sync   copy shared/ into every agent first
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = import.meta.dirname;
const read = (path: string) => readFileSync(join(root, path), "utf8");

const SECTIONS = [
  "Purpose", "Personality", "Scope", "Expertise", "Workflow",
  "Permissions", "Deliverable", "Done when",
];
const NOT_DEVELOPERS = new Set(["orchestrator", "product-planner", "technical-researcher"]);
const READ_ONLY = new Set(["orchestrator", "technical-researcher", "security-reviewer", "code-reviewer"]);

const shared: Record<string, string> = {
  core: read("shared/core.md").trim(),
  engineering: read("shared/engineering.md").trim(),
};

const files = readdirSync(join(root, "specialists")).filter((f) => f.endsWith(".md")).sort();
const names = new Set(files.map((f) => f.slice(0, -3)));
const people = new Map<string, string>();
const steps = new Map<string, string>();
const problems: string[] = [];

for (const file of files) {
  const name = file.slice(0, -3);
  const fail = (message: string) => problems.push(`${name}: ${message}`);
  let text = read(`specialists/${file}`);

  for (const [key, body] of Object.entries(shared)) {
    const block = new RegExp(`<!-- shared:${key} -->[\\s\\S]*?<!-- /shared:${key} -->`);
    const expected = `<!-- shared:${key} -->\n${body}\n<!-- /shared:${key} -->`;
    const needed = key === "core" || !NOT_DEVELOPERS.has(name);
    if (process.argv.includes("--sync") && block.test(text)) text = text.replace(block, () => expected);
    const found = text.match(block)?.[0];
    if (needed && !found) fail(`missing shared ${key} rules`);
    else if (found && found !== expected) fail(`shared ${key} rules are out of date, run with --sync`);
  }
  if (process.argv.includes("--sync")) writeFileSync(join(root, "specialists", file), text);

  const front = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
  const field = (key: string) => front.match(new RegExp(`^${key}: (.+)$`, "m"))?.[1] ?? "";
  if (field("name") !== name) fail("name doesn't match the file name");
  if (field("description").length < 80) fail("description is too thin to route work by");

  const tools = field("tools").replace(/\([^)]*\)/g, "").split(", ");
  if (field("tools") === "") fail("tools must be listed, or the agent gets all of them");
  if (READ_ONLY.has(name) && tools.some((t) => t === "Write" || t === "Edit")) fail("should not edit files");
  if (tools.includes("Agent") !== (name === "orchestrator")) fail("only the orchestrator assigns work");

  const person = text.match(/^# (.+), .+$/m)?.[1];
  if (!person) fail("needs a '# Name, Title' heading");
  else if (people.has(person)) fail(`shares a name with ${people.get(person)}`);
  else people.set(person, name);

  const own = text.split("<!-- shared:")[0] ?? "";
  const sections = new Map(
    own.split(/^## /m).slice(1).map((s) => {
      const end = s.indexOf("\n");
      return [s.slice(0, end).trim(), s.slice(end).trim()] as const;
    }),
  );
  for (const section of SECTIONS) if (!sections.get(section)) fail(`missing section: ${section}`);

  const scope = sections.get("Scope") ?? "";
  const handoffs = [...scope.matchAll(/`([a-z-]+)`/g)].flatMap((m) => m[1] ?? []);
  if (handoffs.length < 2) fail("scope should say who takes neighbouring work");
  for (const target of handoffs) if (!names.has(target)) fail(`hands work to unknown agent ${target}`);

  for (const level of ["Alone", "Ask first", "Never"]) {
    if (!(sections.get("Permissions") ?? "").includes(`**${level}:**`)) fail(`permissions need '${level}'`);
  }
  if (((sections.get("Done when") ?? "").match(/^- /gm) ?? []).length < 3) fail("needs 3 or more done criteria");

  const workflow = (sections.get("Workflow") ?? "").match(/^\d+\. .+$/gm) ?? [];
  if (workflow.length < 4) fail("workflow needs 4 or more steps");
  for (const step of workflow) {
    const key = step.replace(/^\d+\. /, "").toLowerCase();
    if (steps.has(key)) fail(`copies a workflow step from ${steps.get(key)}`);
    steps.set(key, name);
  }
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`${files.length} agents meet the framework.`);
}
