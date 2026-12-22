import { useState, type ReactNode } from "react";
import type { Input } from "../api.ts";
import { call } from "../api.ts";
import { Icon, type IconName } from "../icons.tsx";
import { Button, Choice, Page, TextField, Waiting } from "../parts.tsx";
import { attempt, toast, useQuery } from "../state.ts";

type Rule = Input<"saveRules">["rules"][number];
const ACTIONS: [Rule["action"], string, string][] = [
  ["edit", "Changing files", "src/** or **/*.md"], ["shell", "Running commands", "npm test*"], ["read", "Reading files", "docs/**"],
  ["connector", "Using connectors", "linear/*"], ["deploy", "Deploying", "* to a preview"], ["dns", "Drafting DNS changes", "example.com"], ["agent", "Starting sub-agents", "**"],
];
const EFFECTS: [Rule["effect"], string][] = [["allow", "Allow"], ["ask", "Ask me"], ["deny", "Never"]];
const MARKS: Record<Rule["effect"], IconName> = { allow: "check", ask: "chat", deny: "close" };
const actionName = (action: Rule["action"]) => ACTIONS.find(([id]) => id === action)?.[1] ?? action;
const effectName = (effect: Rule["effect"]) => EFFECTS.find(([id]) => id === effect)?.[1] ?? effect;

export function Rules() {
  const shell = useQuery("shellMode", {}, "rules");
  const query = useQuery("rules", {}, "rules");
  const [rule, setRule] = useState<Rule>({ effect: "allow", action: "shell", pattern: "" });
  const [target, setTarget] = useState("");
  const preview = useQuery(target ? "previewRule" : null, {action:rule.action, target}, "rules");
  const yours = query.data?.yours ?? [];
  const builtIn = query.data?.builtIn ?? [];
  const save = (rules: Rule[], done: string) => attempt(() => call("saveRules", { rules }), done);
  return (
    <Page title="Rules" lead="What agents may do alone, what they must ask about, and what they may never do. Changes apply at once.">
      <p className="quiet-text">Connected agents such as Codex, Gemini CLI, GitHub Copilot, Cursor and goose keep their own permission settings and may not ask before acting, so these rules may not cover them.</p>
      <section className="memo card">
        <h2>Shell access</h2>
        <p>Applies to new commands in Workbench, chat terminals and the built-in dashboard agent. External agents, direct file tools, local services and the standalone CLI keep their own permissions.</p>
        {shell.data && <label>Execution mode <select value={shell.data.mode} onChange={e => {
          const mode = e.target.value as Input<"setShellMode">["mode"];
          void attempt(() => call("setShellMode",{mode}), "Shell policy updated");
        }}>
          <option value="standard">Standard: your system permissions</option>
          {shell.data.isolation && <option value="readonly">Read-only: block writes and network</option>}
          <option value="blocked">Block shell commands</option>
        </select></label>}
        <p className="quiet-text">Read-only uses the macOS sandbox. Commands can still read project files and system resources. Use a separate VM for untrusted code.</p>
      </section>
      <section className="card">
        <header><h2>Add a rule</h2></header>
        <form className="rule-form" onSubmit={(event) => { event.preventDefault();
          const pattern = rule.pattern.trim();
          if (yours.some(one => one.effect === rule.effect && one.action === rule.action && one.pattern === pattern)) { toast("That rule already exists.", true); return; }
          void save([...yours, { ...rule, pattern }], "Added the rule").then((ok) => { if (ok) setRule({ ...rule, pattern: "" }); }); }}>
          <div className="field"><span className="word" aria-hidden="true">Answer</span><Choice label="Answer" value={rule.effect} options={EFFECTS} onChange={(effect) => setRule({ ...rule, effect })} /></div>
          <div className="field"><label htmlFor="action">When</label><select id="action" value={rule.action} onChange={(event) => setRule({ ...rule, action: event.target.value as Rule["action"] })}>{ACTIONS.map(([id, text]) => <option key={id} value={id}>{text}</option>)}</select></div>
          <TextField label="Matching" value={rule.pattern} onChange={(pattern) => setRule({ ...rule, pattern })} placeholder={ACTIONS.find(([id]) => id === rule.action)?.[2] ?? ""} />
          <Button type="submit" kind="solid" disabled={rule.pattern.trim() === "" || !query.data}>Add rule</Button>
        </form>
        {rule.effect === "allow" && rule.action === "shell" && <p className="hint">Allowed commands run without asking, with your account's access to files and the network. Commands that chain, redirect or run others inside them still ask.</p>}
        {rule.effect === "allow" && rule.action === "deploy" && <p className="hint">Matching deploys will go out without asking you.</p>}
      </section>
      <section className="card memo">
        <h2>Test saved rules</h2>
        <p>Check the selected action above without running anything. Unsaved changes are excluded.</p>
        <TextField label={actionName(rule.action)} value={target} onChange={setTarget} placeholder="Enter a sample target" />
        <output>{target && (preview.error ?? (preview.loading ? "Checking…" : preview.data && effectName(preview.data)))}</output>
      </section>
      <section>
        <h2>Your rules</h2>
        <p className="quiet-text">Never always wins. Otherwise a lower rule beats a higher one, and yours beat the built-in ones.</p>
        <Waiting {...query} loading={query.loading && !query.data} what="rules" />
        {yours.length > 0 && (
          <ul className="rows">{yours.map((one, i) => (
            <RuleRow key={i} rule={one}><Button kind="quiet" aria-label={`Remove ${effectName(one.effect)}, ${actionName(one.action)}, ${one.pattern}`} onClick={() => save(yours.filter((_, other) => other !== i), "Removed the rule")}>Remove</Button></RuleRow>
          ))}</ul>
        )}
        {query.data && yours.length === 0 && <p className="no-rules">You haven't added any yet, so the built-in rules decide.</p>}
      </section>
      {builtIn.length > 0 && (
        <details className="built-in">
          <summary><span className="closed">Show built-in rules</span><span className="opened">Hide built-in rules</span></summary>
          <ul className="rows">{builtIn.map((one, i) => <RuleRow key={i} rule={one} />)}</ul>
        </details>
      )}
    </Page>
  );
}

function RuleRow({ rule: { effect, action, pattern }, children }: { rule: Rule; children?: ReactNode }) {
  return <li className="rule"><span className={`mark-${effect}`}><Icon name={MARKS[effect]} /></span><b>{effectName(effect)}</b><span>{actionName(action)}</span><code>{pattern}</code>{children}</li>;
}
