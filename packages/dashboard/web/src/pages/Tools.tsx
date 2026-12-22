import { useRef, useState } from "react";
import { Button, Page } from "../parts.tsx";
import { utilities, type Utility } from "./utilities.ts";
import "./tools.css";

const groups = [...new Set(utilities.map(tool => tool.group))];

export function Tools() {
  const [search, setSearch] = useState("");
  const [selected, select] = useState(utilities[0]!);
  const [input, setInput] = useState("");
  const [output, setOutput] = useState<string>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const version = useRef(0);
  const visible = utilities.filter(tool => (tool.group + " " + tool.name).toLowerCase().includes(search.trim().toLowerCase()));
  function change(text: string, tool: Utility = selected) {
    version.current++;
    select(tool);
    setInput(text);
    setError("");
    setNotice("");
    setOutput(undefined);
  }
  async function run() {
    change(input);
    const token = version.current;
    try {
      if (selected.example && input.length > 100000) throw new Error("Use up to 100,000 characters at a time.");
      const result = await selected.run(input);
      if (token === version.current) setOutput(result);
    } catch (e) {
      if (token === version.current) setError(e instanceof Error ? e.message : "Check the input.");
    }
  }
  return (
    <Page title="Tools" lead={utilities.length + " utilities that run on this device. Your input stays in this tab."}>
      <div className="toolbox">
        <section aria-label="Tool library">
          <input type="search" aria-label="Find a tool" placeholder="Find a tool" value={search} onChange={e => setSearch(e.target.value)} />
          <div className="tool-list">
            {!visible.length && <p>No matching tools</p>}
            {groups.map(group => {
              const list = visible.filter(t => t.group === group);
              return list.length > 0 && <section key={group}>
                <h3>{group} <small>{list.length}</small></h3>
                {list.map(t => <button key={t.name} aria-pressed={selected === t} onClick={() => change(input,t)}>{t.name}</button>)}
              </section>;
            })}
          </div>
        </section>
        <section className="tool-editor">
          <small>{selected.group}</small>
          <h2>{selected.name}</h2>
          {selected.example && <>
            <div><label htmlFor="tool-input">Input</label>
              <Button kind="quiet" onClick={() => change(selected.example)}>Use example</Button>
              <Button kind="quiet" onClick={() => change("")}>Clear</Button>
            </div>
            <textarea id="tool-input" rows={7} spellCheck={false} autoComplete="off" placeholder={selected.example} value={input}
              onChange={e => change(e.target.value)} />
          </>}
          <Button kind="solid" disabled={Boolean(selected.example) && !input} onClick={run}>{selected.example ? "Run tool" : "Generate"}</Button>
          {error && <p role="alert">{error}</p>}
          {output !== undefined && <>
            <div><label htmlFor="tool-output">Result</label>
              <Button kind="quiet" onClick={() => change(output)}>Use as input</Button>
              <Button kind="quiet" onClick={async () => {
                try { await navigator.clipboard.writeText(output); setNotice("Copied"); }
                catch { setNotice("Select the result and copy manually."); }
              }}>Copy</Button>
            </div>
            <textarea readOnly id="tool-output" rows={7} value={output} placeholder="Empty result" />
          </>}
          <small role="status">{notice || (output !== undefined && output.length + " characters")}</small>
        </section>
      </div>
    </Page>
  );
}
