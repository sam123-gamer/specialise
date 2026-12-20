import { useState } from "react";
import type { ProviderInfo } from "../../shared/types.ts";
import { call } from "./api.ts";
import { Button, Dialog, Lamp, Link, Waiting } from "./parts.tsx";
import { useQuery } from "./state.ts";

export interface Picked { provider: string | null; model: string | null }

/** Chooses a model from any connected provider. */
export function ModelPicker({ value, onPick, disabled }: { value: Picked; onPick(provider: string, model: string): unknown; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="picker" disabled={disabled} title={value.model ?? undefined} onClick={() => setOpen(true)}>
        <span className="unseen">Model: </span>{value.model ?? "Choose a model"}
      </button>
      {open && <Models value={value} onClose={() => setOpen(false)} onPick={(provider, model) => { setOpen(false); onPick(provider, model); }} />}
    </>
  );
}

const usable = ({ connected, access, kind }: ProviderInfo) => connected !== null || access === "none" || kind === "ollama";

function Models({ value, onPick, onClose }: { value: Picked; onPick(provider: string, model: string): void; onClose(): void }) {
  const providers = useQuery("providers", {}, "connections");
  const ready = providers.data?.filter(usable) ?? [];
  const [chosen, setChosen] = useState(value.provider);
  const provider = ready.find(({ id }) => id === chosen) ?? ready[0];
  const [search, setSearch] = useState("");
  const models = useQuery(provider ? "models" : null, { id: provider?.id ?? "" });
  const typed = search.trim();
  const found = models.data?.filter(({ id }) => id.toLowerCase().includes(typed.toLowerCase())) ?? [];
  return (
    <Dialog title="Choose a model" onClose={onClose} wide>
      <Waiting {...providers} loading={providers.loading && !providers.data} what="providers" />
      <div className="model-picker">
        <ul aria-label="Providers">
          {ready.map(({ id, name, connected }) => (
            <li key={id}><button type="button" aria-pressed={id === provider?.id} onClick={() => setChosen(id)}><Lamp tone={connected ? "good" : "off"} />{name}</button></li>
          ))}
          <li><Link to="/connections" className="more">Connect another</Link></li>
        </ul>
        <div>
          <input type="search" aria-label="Search models" placeholder="Search, or type a model's name" value={search} onChange={(event) => setSearch(event.target.value)} />
          <Waiting {...models} loading={models.loading && !models.data} what="models" />
          <ul className="models" aria-label="Models">
            {provider && typed !== "" && !found.some(({ id }) => id === typed) && (
              <li><button type="button" onClick={() => onPick(provider.id, typed)}><span>{typed}</span><small>Use this name</small></button></li>
            )}
            {provider && found.slice(0, 200).map(({ id, free, context, note }) => (
              <li key={id}>
                <button type="button" aria-pressed={id === value.model && provider.id === value.provider} onClick={() => onPick(provider.id, id)}>
                  <span>{id}</span><small>{[free && "Free", note, context && `${Math.round(context / 1000)}K memory`].filter(Boolean).join(", ")}</small>
                </button>
              </li>
            ))}
          </ul>
          {provider && models.data?.length === 0 && <p className="hint">{provider.kind === "ollama" ? "No models downloaded yet. Get one from Connections." : `${provider.name} didn't list any models. Type the name of one to use it.`}</p>}
        </div>
      </div>
    </Dialog>
  );
}

export function ProjectForm({ onDone }: { onDone(path: string): void }) {
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<{ path: string } | null>) => {
    setError(null);
    try {
      const project = await work();
      if (project) onDone(project.path);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  };
  return (
    <form className="project-form" onSubmit={(event) => { event.preventDefault(); void run(() => call("addProject", { path })); }}>
      <div className="field">
        <label htmlFor="project-path">Folder</label>
        <input id="project-path" value={path} placeholder="~/Projects/my-app" spellCheck={false} autoComplete="off" onChange={(event) => setPath(event.target.value)} />
        {error && <p className="error" role="alert">{error}</p>}
      </div>
      <div className="actions">
        {navigator.platform.startsWith("Mac") && <Button onClick={() => run(() => call("chooseProject"))}>Choose in Finder</Button>}
        <Button type="submit" kind="solid" disabled={path.trim() === ""}>Open folder</Button>
      </div>
    </form>
  );
}
