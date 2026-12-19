import { useState } from "react";
import type { Input } from "../api.ts";
import { call } from "../api.ts";
import { Button, Page, TextField, Waiting } from "../parts.tsx";
import { attempt, useQuery } from "../state.ts";

type Rule = Input<"saveRules">["rules"][number];
const ACTIONS: [Rule["action"], string, string][] = [
  ["edit", "Changing files", "src/** or **/*.md"], ["shell", "Running commands", "npm test*"], ["read", "Reading files", "docs/**"],
  ["connector", "Using connectors", "linear/*"], ["deploy", "Deploying", "* to a preview"], ["dns", "Drafting DNS changes", "example.com"], ["agent", "Starting sub-agents", "**"],
];
const EFFECTS: [Rule["effect"], string][] = [["allow", "Allow"], ["ask", "Ask me"], ["deny", "Never"]];
const actionName = (action: Rule["action"]) => ACTIONS.find(([id]) => id === action)?.[1] ?? action;
const effectName = (effect: Rule["effect"]) => EFFECTS.find(([id]) => id === effect)?.[1] ?? effect;

export function Rules() {
  const query = useQuery("rules", {}, "rules");
  const [rule, setRule] = useState<Rule>({ effect: "allow", action: "shell", pattern: "" });
  const yours = query.data?.yours ?? [];
  const save = (rules: Rule[], done: string) => attempt(() => call("saveRules", { rules }), done);
  return (
    <Page title="Rules" lead="What agents may do alone, what they must ask about, and what they may never do. Changes apply at once.">
      <section>
        <h2>Your rules</h2>
        <p className="quiet-text">Never always wins. Otherwise a lower rule beats a higher one, and yours beat the built-in ones.</p>
        <Waiting {...query} loading={query.loading && !query.data} what="rules" />
        {yours.length > 0 && (
          <ul className="rows">{yours.map((one, i) => (
            <li key={i} className="row rule"><b className={one.effect}>{effectName(one.effect)}</b><span>{actionName(one.action)}</span><code>{one.pattern}</code>
              <Button kind="quiet" onClick={() => save(yours.filter((_, other) => other !== i), "Removed the rule")}>Remove</Button></li>
          ))}</ul>
        )}
        <form className="inline-form" onSubmit={(event) => { event.preventDefault(); void save([...yours, rule], "Added the rule").then((ok) => { if (ok) setRule({ ...rule, pattern: "" }); }); }}>
          <div className="field"><label htmlFor="effect">Answer</label><select id="effect" value={rule.effect} onChange={(event) => setRule({ ...rule, effect: event.target.value as Rule["effect"] })}>{EFFECTS.map(([id, text]) => <option key={id} value={id}>{text}</option>)}</select></div>
          <div className="field"><label htmlFor="action">When</label><select id="action" value={rule.action} onChange={(event) => setRule({ ...rule, action: event.target.value as Rule["action"] })}>{ACTIONS.map(([id, text]) => <option key={id} value={id}>{text}</option>)}</select></div>
          <TextField label="Matching" value={rule.pattern} onChange={(pattern) => setRule({ ...rule, pattern })} placeholder={ACTIONS.find(([id]) => id === rule.action)?.[2] ?? ""} />
          <Button type="submit" kind="solid" disabled={rule.pattern.trim() === ""}>Add rule</Button>
        </form>
        {rule.effect === "allow" && rule.action === "shell" && <p className="hint">Allowed commands run without asking, with your account's access to files and the network. Commands that chain, redirect or run others inside them still ask.</p>}
        {rule.effect === "allow" && rule.action === "deploy" && <p className="hint">Matching deploys will go out without asking you.</p>}
      </section>
      <section>
        <h2>Built in</h2>
        <ul className="rows">{query.data?.builtIn.map((one, i) => <li key={i} className="row rule"><b className={one.effect}>{effectName(one.effect)}</b><span>{actionName(one.action)}</span><code>{one.pattern}</code></li>)}</ul>
      </section>
    </Page>
  );
}
