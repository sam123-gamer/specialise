/** Connects the keyboard, the engine and the screen. */
import { totalmem } from "node:os";
import {
  AnthropicProvider, CATALOG, connect, listModels, looksLikeKey, needsKey, Ollama, OLLAMA_DOWNLOADS, saveSettings, Session, settingsFor,
  type Access, type Approval as Decision, type CatalogEntry, type Credentials, type EngineEvent,
  type KeyStore, type ModelInfo, type ProposedAction, type Provider, type Settings,
} from "@specialise/engine";
import { Editor, type Key } from "./editor.ts";
import type { Frame } from "./screen.ts";
import { filterOptions, render, type Dialog, type Item, type Option, type State, type View } from "./view.ts";

/** Where frames go. The real one is Screen; tests use their own. */
export interface Display {
  readonly columns: number;
  readonly rows: number;
  draw(frame: Frame): void;
}

export interface AppOptions {
  folder: string;
  display: Display;
  keys: KeyStore;
  settings: Settings;
  settingsPath: string;
  env?: NodeJS.ProcessEnv;
  quit(): void;
}

const CLAUDE = { id: "anthropic", name: "Claude", model: "claude-opus-5-5" };

const SECTIONS: [Access, string][] = [
  ["local", "On this computer, free"],
  ["none", "Free, no account needed"],
  ["free", "Free models or allowance, free account"],
  ["trial", "Trial credit, then paid"],
  ["paid", "Paid"],
];

/** Keys typed just before a question appears were meant for something else. */
const SETTLE_MS = 600;
const FRAME_MS = 33;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class App {
  readonly #options: AppOptions;
  readonly #settings: Settings;
  readonly #env: NodeJS.ProcessEnv;
  readonly state: State;
  #session: Session | null = null;
  #provider: Provider | null = null;
  #entryId: string | null = null;
  #running: Promise<unknown> | null = null;
  #decide: ((decision: Decision) => void) | null = null;
  /** Approval keys are ignored until this time. */
  #armedAt = 0;
  #lastKeyAt = 0;
  #startedAt = 0;
  #view: View | null = null;
  #drawTimer: NodeJS.Timeout | null = null;
  #ticker: NodeJS.Timeout | null = null;
  #hintTimer: NodeJS.Timeout | null = null;
  #quitting = false;
  /** Cancels whatever the open dialog is waiting for. */
  #dialogWork: AbortController | null = null;

  constructor(options: AppOptions) {
    this.#options = options;
    this.#settings = options.settings;
    this.#env = options.env ?? process.env;
    this.state = {
      folder: options.folder, provider: null, model: null, items: [], composer: new Editor(), scroll: 0,
      expanded: false, busy: false, engine: "idle", elapsed: 0, tick: 0, approval: null, dialog: null, hint: null,
    };
  }

  /** Goes back to the model used last time, if it can. */
  async restore(): Promise<void> {
    const { provider, model } = this.#settings;
    if (provider === undefined || model === undefined) return this.draw();
    if (provider === CLAUDE.id) {
      this.#use(new AnthropicProvider(), CLAUDE, model);
      return;
    }
    const entry = CATALOG.find(({ id }) => id === provider);
    if (!entry) return this.draw();
    const credentials = await this.#credentials(entry);
    if (needsKey(entry) && credentials.key === undefined) {
      this.#note(`${entry.name} needs its key again. Press Ctrl+O to choose a model.`, "info");
      return;
    }
    if (entry.kind === "ollama" && !(await new Ollama().version())) {
      this.#note("Ollama isn't running. Press Ctrl+O to start it or choose another model.", "info");
      return;
    }
    this.#use(connect(entry, credentials), entry, model);
  }

  /** Uses a provider given on the command line. */
  useDirect(provider: Provider, name: string, model: string): void {
    this.#use(provider, { id: "", name }, model);
  }

  openProvider(id: string): void {
    const entry = CATALOG.find((candidate) => candidate.id === id);
    if (entry) void this.#choose(entry);
    else if (id === CLAUDE.id) this.#useClaude();
    else this.#openProviders();
  }

  draw(): void {
    this.#drawTimer ??= setTimeout(() => {
      this.#drawTimer = null;
      this.drawNow();
    }, FRAME_MS);
  }

  drawNow(): void {
    const { display } = this.#options;
    this.#view = render(this.state, display.columns, display.rows);
    this.state.scroll = Math.min(this.state.scroll, this.#view.maxScroll);
    display.draw(this.#view.frame);
  }

  paste(text: string): void {
    const value = text.replace(/\r\n?/g, "\n");
    const { dialog, approval, composer } = this.state;
    if (approval && !dialog) return; // A paste must never answer a question.
    if (dialog?.kind === "input") dialog.value.insert(value.trim());
    else if (dialog?.kind === "list") dialog.query.insert(value.replace(/\s+/g, " ").trim());
    else if (!dialog) composer.insert(value.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, ""));
    this.draw();
  }

  press(key: Key): void {
    const now = Date.now();
    this.#press(key, now);
    this.#lastKeyAt = now;
    this.draw();
  }

  /** Stops any work, gives it a moment to clean up, then leaves. */
  async quit(): Promise<void> {
    if (this.#quitting) return this.#options.quit();
    this.#quitting = true;
    this.#dialogWork?.abort();
    this.#session?.stop();
    if (this.#running) await Promise.race([this.#running, new Promise((resolve) => setTimeout(resolve, 5000))]);
    this.#options.quit();
  }

  #press(key: Key, now: number): void {
    const { state } = this;
    if (key.ctrl && key.name === "c") return this.#interrupt();
    if (state.dialog) return this.#pressDialog(state.dialog, key);
    if (key.ctrl && key.name === "p") return this.#openMenu();
    if (key.ctrl && key.name === "o") return this.#openModels();
    if (key.ctrl && key.name === "e") {
      state.expanded = !state.expanded;
      return;
    }
    if (state.approval) return this.#pressApproval(key, now);

    const page = Math.max(1, this.#options.display.rows - 12);
    if (key.name === "pageup") state.scroll += page;
    else if (key.name === "pagedown") state.scroll = Math.max(0, state.scroll - page);
    else if (key.name === "end" && state.composer.text === "") state.scroll = 0;
    else if (key.name === "up") state.composer.moveLine(-1) || (state.scroll += 1);
    else if (key.name === "down") state.composer.moveLine(1) || (state.scroll = Math.max(0, state.scroll - 1));
    else if (key.name === "escape") {
      if (state.busy) this.#session?.stop();
    } else if (key.name === "enter" || key.name === "return" && key.meta) state.composer.insert("\n");
    else if (key.name === "return") this.#submit();
    else if (key.text === "/" && state.composer.text === "") this.#openMenu();
    else state.composer.press(key);
  }

  #interrupt(): void {
    const { state } = this;
    if (state.dialog) return this.#closeDialog();
    if (state.busy) return this.#session?.stop();
    if (state.composer.text !== "") {
      state.composer.text = "";
      return;
    }
    if (state.hint === QUIT_HINT) return void this.quit();
    this.#hint(QUIT_HINT);
  }

  #hint(text: string): void {
    if (this.#hintTimer) clearTimeout(this.#hintTimer);
    this.state.hint = text;
    this.#hintTimer = setTimeout(() => {
      this.state.hint = null;
      this.draw();
    }, 2500);
    this.#hintTimer.unref();
  }

  #submit(): void {
    const { state } = this;
    const prompt = state.composer.text.trim();
    if (!this.#session) return this.#openProviders();
    if (prompt === "") return;
    state.composer.text = "";
    state.scroll = 0;
    if (state.busy) {
      this.#session.steer(prompt);
      this.#hint("It will see that before its next step.");
      return;
    }
    state.busy = true;
    state.elapsed = 0;
    this.#startedAt = Date.now();
    this.#ticker = setInterval(() => {
      state.tick += 1;
      state.elapsed = Math.floor((Date.now() - this.#startedAt) / 1000);
      this.draw();
    }, 100);
    this.#running = this.#session.send(prompt).finally(() => {
      if (this.#ticker) clearInterval(this.#ticker);
      state.busy = false;
      this.#running = null;
      this.draw();
    });
  }

  // Approvals

  #approve = (proposal: ProposedAction, signal: AbortSignal): Promise<Decision> =>
    new Promise((resolve, reject) => {
      const settle = () => {
        this.#decide = null;
        this.state.approval = null;
        signal.removeEventListener("abort", onAbort);
        this.draw();
      };
      const onAbort = () => {
        settle();
        reject(signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.#decide = (decision) => {
        settle();
        resolve(decision);
      };
      this.state.approval = { proposal, choice: 0, scroll: 0 };
      const now = Date.now();
      this.#armedAt = now - this.#lastKeyAt < SETTLE_MS ? now + SETTLE_MS : now + SETTLE_MS / 2;
      this.draw();
    });

  #pressApproval(key: Key, now: number): void {
    const approval = this.state.approval as NonNullable<State["approval"]>;
    if (key.name === "up") approval.scroll = Math.max(0, approval.scroll - 1);
    else if (key.name === "down") approval.scroll = Math.min(this.#view?.maxPreview ?? 0, approval.scroll + 1);
    else if (key.name === "escape") this.#decide?.("deny");
    else if (now < this.#armedAt) this.#armedAt = now + SETTLE_MS; // Still typing.
    else if (key.name === "left") approval.choice = Math.max(0, approval.choice - 1) as 0 | 1 | 2;
    else if (key.name === "right" || key.name === "tab") approval.choice = ((approval.choice + 1) % 3) as 0 | 1 | 2;
    else if (key.name === "return") this.#decide?.((["once", "session", "deny"] as const)[approval.choice]);
    else if (key.text === "y") this.#decide?.("once");
    else if (key.text === "n") this.#decide?.("deny");
  }

  // What the engine reports

  #onEvent = (event: EngineEvent): void => {
    if (event.agent !== undefined) return; // A sub-agent shows as one line. Its questions still appear.
    const { items } = this.state;
    const last = items.at(-1);
    const tool = (id: string) => items.findLast((item) => item.type === "tool" && item.callId === id) as Extract<Item, { type: "tool" }> | undefined;
    switch (event.type) {
      case "run_started": items.push({ type: "user", text: event.prompt }); break;
      case "steered": items.push({ type: "user", text: event.text }); break;
      case "state": this.state.engine = event.state; break;
      case "text":
        if (last?.type === "assistant") last.text += event.text;
        else items.push({ type: "assistant", text: event.text });
        break;
      case "turn_discarded": if (last?.type === "assistant") items.pop(); break;
      case "retrying":
        this.#note(`${event.reason.replace(/[^.!?]$/, "$&.")} Trying again in ${Math.ceil(event.delayMs / 1000)}s.`, "info");
        break;
      case "tool_requested": items.push({ type: "tool", callId: event.call.id, name: event.call.name }); break;
      case "approval_requested":
      case "tool_started": {
        const item = tool(event.callId);
        if (item) item.proposal = event.proposal;
        break;
      }
      case "tool_finished": {
        const item = tool(event.callId);
        if (item) Object.assign(item, { output: event.output, isError: event.isError });
        break;
      }
      case "run_finished":
        if (event.status === "stopped") this.#note("Stopped.", "info");
        else if (event.status !== "completed") {
          const detail = event.detail ?? "It couldn't finish.";
          this.#note(/answered 40[13]/.test(detail) ? `${detail}\nPress Ctrl+P to change the key.` : detail, "bad");
        }
        break;
      case "compacted": this.#note("The conversation was getting long, so it was condensed.", "info"); break;
      case "undone": {
        const { restored, skipped } = event;
        this.#note(restored.length > 0 ? `Put back ${restored.join(", ")}.` : "There are no file changes to undo.", restored.length > 0 ? "good" : "info");
        if (skipped.length > 0) this.#note(`Left alone because they changed since: ${skipped.join(", ")}.`, "info");
        break;
      }
    }
    this.draw();
  };

  #note(text: string, tone: "info" | "good" | "bad"): void {
    this.state.items.push({ type: "note", text, tone });
    this.draw();
  }

  // Dialogs

  #open(dialog: Dialog): void {
    this.#dialogWork?.abort();
    this.#dialogWork = null;
    this.state.dialog = dialog;
    this.draw();
  }

  #closeDialog(): void {
    this.#dialogWork?.abort();
    this.#dialogWork = null;
    this.state.dialog = null;
    this.draw();
  }

  /** Runs work that belongs to the open dialog. If the dialog goes away, so does the work. */
  async #during<T>(work: (signal: AbortSignal) => Promise<T>, done: (result: T) => void, failed: (message: string) => void): Promise<void> {
    const controller = new AbortController();
    this.#dialogWork = controller;
    const ticker = setInterval(() => {
      this.state.tick += 1;
      this.draw();
    }, 100);
    try {
      const result = await work(controller.signal);
      if (!controller.signal.aborted) done(result);
    } catch (error) {
      if (!controller.signal.aborted) failed(messageOf(error));
    } finally {
      clearInterval(ticker);
      if (this.#dialogWork === controller) this.#dialogWork = null;
      this.draw();
    }
  }

  #pressDialog(dialog: Dialog, key: Key): void {
    if (key.name === "escape") return this.#closeDialog();
    if (dialog.kind === "input") {
      if (key.name === "return") dialog.submit(dialog.value.text.trim());
      else dialog.value.press(key);
      return;
    }
    if (dialog.kind !== "list") return;
    const options = filterOptions(dialog);
    const step = { up: -1, down: 1, pageup: -10, pagedown: 10 }[key.name ?? ""];
    if (step !== undefined) dialog.index = Math.max(0, Math.min(options.length - 1, dialog.index + step));
    else if (key.name === "return") {
      if (!dialog.loading) options[dialog.index]?.pick();
    } else if (dialog.query.press(key)) dialog.index = 0;
  }

  #list(title: string, placeholder: string, options: Option[], extra: { error?: string; custom?(text: string): Option } = {}): Extract<Dialog, { kind: "list" }> {
    const dialog = { kind: "list" as const, title, placeholder, options, index: 0, query: new Editor(), ...extra };
    this.#open(dialog);
    return dialog;
  }

  #ask(title: string, help: string, secret: boolean, submit: (text: string) => void, error?: string): void {
    this.#open({ kind: "input", title, help, secret, value: new Editor(), submit, ...(error === undefined ? {} : { error }) });
  }

  #openMenu(): void {
    const { state } = this;
    const then = (act: () => void) => () => {
      this.#closeDialog();
      act();
    };
    const entry = CATALOG.find(({ id }) => id === this.#entryId);
    const options: Option[] = [];
    if (state.busy) {
      const paused = state.engine === "paused";
      options.push(
        { label: "Stop this task", tag: "Esc", pick: then(() => this.#session?.stop()) },
        { label: paused ? "Carry on" : "Pause before the next step", pick: then(() => (paused ? this.#session?.resume() : this.#session?.pause())) },
      );
    } else {
      options.push({ label: "Change model", tag: "Ctrl+O", pick: () => this.#openModels() });
      options.push({ label: "Change provider", tag: `${CATALOG.length} available`, pick: () => this.#openProviders() });
      if (this.#session) {
        options.push(
          { label: "Undo the last file changes", pick: then(() => void this.#session?.undo()) },
          { label: "Start a new conversation", pick: then(() => this.#startOver()) },
        );
      }
      if (entry?.kind === "ollama") options.push({ label: "Download an Ollama model", pick: () => this.#openDownloads(entry) });
      if (entry && entry.access !== "local") {
        const saved = this.#settings.connected.includes(entry.id);
        options.push({ label: `${saved ? "Change the" : "Add a"} ${entry.name} key`, pick: () => this.#askForKey(entry) });
        if (saved) options.push({ label: `Forget the ${entry.name} key`, pick: then(() => void this.#forget(entry)) });
      }
    }
    options.push(
      { label: "Keyboard shortcuts", pick: () => this.#open({ kind: "help" }) },
      { label: "Quit", tag: "Ctrl+C", pick: then(() => void this.quit()) },
    );
    this.#list("Menu", "Type to search", options);
  }

  #startOver(): void {
    this.state.items = [];
    this.state.scroll = 0;
    if (this.#provider && this.state.model) this.#session = this.#newSession(this.#provider, this.state.model);
  }

  async #forget(entry: CatalogEntry): Promise<void> {
    await this.#options.keys.remove(entry.id);
    this.#settings.connected = this.#settings.connected.filter((id) => id !== entry.id);
    await this.#save();
    this.#note(`Removed the saved key for ${entry.name}. It stays in use until you change model or quit.`, "info");
  }

  // Providers and models

  #openProviders(): void {
    if (this.#refuseWhileBusy()) return;
    const ready = (entry: CatalogEntry) => this.#settings.connected.includes(entry.id) || !!this.#env[entry.keyEnv];
    const option = (entry: CatalogEntry, section: string): Option => ({
      label: entry.name, section,
      ...(ready(entry) && entry.access !== "local" ? { tag: "connected" } : {}),
      detail: entry.note ?? new URL(entry.docs).host,
      pick: () => void this.#choose(entry),
    });
    const connected = CATALOG.filter((entry) => entry.access !== "local" && ready(entry));
    const options = connected.map((entry) => option(entry, "Connected"));
    for (const [access, section] of SECTIONS) {
      options.push(...CATALOG.filter((entry) => entry.access === access && !connected.includes(entry)).map((entry) => option(entry, section)));
    }
    options.push({
      label: CLAUDE.name, section: "Paid", detail: "From Anthropic. Uses ANTHROPIC_API_KEY.",
      ...(this.#env.ANTHROPIC_API_KEY ? { tag: "connected" } : {}), pick: () => this.#useClaude(),
    });
    this.#list("Choose a provider", "Search by name, or type free", options);
  }

  #openModels(): void {
    if (this.#refuseWhileBusy()) return;
    const entry = CATALOG.find(({ id }) => id === this.#entryId);
    if (entry) void this.#choose(entry);
    else this.#openProviders();
  }

  #refuseWhileBusy(): boolean {
    if (this.state.busy) this.#hint("Stop the task before changing the model.");
    return this.state.busy;
  }

  async #credentials(entry: CatalogEntry): Promise<Credentials> {
    const settings = Object.fromEntries(settingsFor(entry).flatMap((name) => {
      const value = this.#settings.values[name] ?? this.#env[name];
      return value ? [[name, value]] : [];
    }));
    const saved = this.#settings.connected.includes(entry.id) ? await this.#options.keys.get(entry.id) : undefined;
    const key = saved ?? (this.#env[entry.keyEnv] || undefined);
    return { settings, ...(key === undefined ? {} : { key }) };
  }

  /** Collects whatever the provider still needs, then shows its models. */
  async #choose(entry: CatalogEntry): Promise<void> {
    if (entry.kind === "ollama") return this.#openOllama(entry);
    const credentials = await this.#credentials(entry);
    const missing = settingsFor(entry).find((name) => !credentials.settings?.[name]);
    if (missing !== undefined) {
      const name = missing === "CLOUDFLARE_ACCOUNT_ID" ? "account ID" : missing;
      return this.#ask(`${entry.name} ${name}`, `Find it in your ${entry.name} dashboard.`, false, (value) => {
        if (!/^[\w.-]+$/.test(value)) return;
        this.#settings.values[missing] = value;
        void this.#save();
        void this.#choose(entry);
      });
    }
    if (needsKey(entry) && credentials.key === undefined) return this.#askForKey(entry);
    this.#showModels(entry, credentials);
  }

  #askForKey(entry: CatalogEntry, error?: string): void {
    const { keys } = this.#options;
    const help = [
      `Get a key: ${entry.docs}`,
      ...(entry.note ? [entry.note] : []),
      keys.permanent ? "Saved in your Mac's keychain." : "Kept until you close SPECIALISE.",
    ].join("\n");
    this.#ask(`${entry.name} key`, help, true, (key) => {
      if (!looksLikeKey(key)) return this.#askForKey(entry, "That doesn't look like a key. Copy it again, without spaces.");
      void this.#saveKey(entry, key);
    }, error);
  }

  async #saveKey(entry: CatalogEntry, key: string): Promise<void> {
    try {
      await this.#options.keys.set(entry.id, key);
    } catch (error) {
      return this.#askForKey(entry, messageOf(error));
    }
    if (!this.#settings.connected.includes(entry.id)) this.#settings.connected.push(entry.id);
    await this.#save();
    await this.#choose(entry);
  }

  #showModels(entry: CatalogEntry, credentials: Credentials): void {
    const use = (model: string) => this.#use(connect(entry, credentials), entry, model);
    const dialog = this.#list(`${entry.name} models`, "Search, or type a model's name", [], {
      custom: (text) => ({ label: text, tag: "use this name", pick: () => use(text) }),
    });
    dialog.loading = "Getting the list";
    void this.#during(
      (signal) => listModels(entry, credentials, signal),
      (models) => {
        delete dialog.loading;
        dialog.options = models.map((model) => this.#modelOption(entry, model, use));
        if (entry.kind === "ollama") dialog.options.push({ label: "Download another model", section: "More", pick: () => this.#openDownloads(entry) });
        else if (models.length === 0) dialog.error = `${entry.name} didn't list any models. Type the name of one to use it.`;
      },
      (message) => {
        delete dialog.loading;
        if (message.includes("didn't accept that key")) return this.#askForKey(entry, message);
        dialog.error = message;
      },
    );
  }

  #modelOption(entry: CatalogEntry, model: ModelInfo, use: (id: string) => void): Option {
    const mixed = entry.access !== "local" && entry.access !== "paid";
    const context = model.context ? `${Math.round(model.context / 1000)}K memory` : undefined;
    return {
      label: model.id,
      ...(mixed ? { section: model.free ? "Free" : "Paid, or price not given" } : {}),
      ...(model.note ?? context ? { tag: model.note ?? context as string } : {}),
      pick: () => use(model.id),
    };
  }

  #useClaude(): void {
    if (!this.#env.ANTHROPIC_API_KEY) {
      this.#closeDialog();
      this.#note("To use Claude, quit, set ANTHROPIC_API_KEY, then start again.", "info");
      return;
    }
    this.#use(new AnthropicProvider(), CLAUDE, CLAUDE.model);
  }

  #use(provider: Provider, { id, name }: { id: string; name: string }, model: string): void {
    this.#closeDialog();
    this.#provider = provider;
    this.#entryId = id;
    this.state.provider = name;
    this.state.model = model;
    if (this.#session) this.#session.use(provider, model);
    else this.#session = this.#newSession(provider, model);
    if (id !== "") {
      Object.assign(this.#settings, { provider: id, model });
      void this.#save();
    }
  }

  #newSession(provider: Provider, model: string): Session {
    return new Session({ root: this.#options.folder, provider, model, approve: this.#approve, onEvent: this.#onEvent });
  }

  async #save(): Promise<void> {
    try {
      await saveSettings(this.#options.settingsPath, this.#settings);
    } catch (error) {
      this.#note(`Couldn't save your settings: ${messageOf(error)}`, "bad");
    }
  }

  // Ollama

  async #openOllama(entry: CatalogEntry): Promise<void> {
    const server = new Ollama();
    if (!(await server.version())) {
      this.#list("Ollama isn't running", "Type to search", [
        { label: "Start Ollama", detail: "It keeps running after you quit, until you restart your computer.", pick: () => this.#startOllama(entry, server) },
        { label: "Choose another provider", pick: () => this.#openProviders() },
      ]);
      return;
    }
    const controller = new AbortController();
    this.#dialogWork = controller;
    try {
      const models = await server.models(controller.signal);
      if (controller.signal.aborted) return;
      if (models.length === 0) this.#openDownloads(entry);
      else this.#showModels(entry, {});
    } catch (error) {
      this.#closeDialog();
      this.#note(messageOf(error), "bad");
    }
  }

  #startOllama(entry: CatalogEntry, server: Ollama): void {
    this.#open({ kind: "progress", title: "Starting Ollama", status: "This takes a few seconds", ratio: null });
    void this.#during(
      (signal) => server.start(signal),
      () => void this.#openOllama(entry),
      (message) => {
        this.#closeDialog();
        this.#note(message, "bad");
      },
    );
  }

  #openDownloads(entry: CatalogEntry): void {
    const memory = Math.round(totalmem() / 1024 ** 3);
    const fits = OLLAMA_DOWNLOADS.filter((model) => model.memory <= memory);
    const best = fits.at(-1);
    const sorted = [...OLLAMA_DOWNLOADS].sort((a, b) => Number(b === best) - Number(a === best));
    this.#list("Download a model for Ollama", "Search, or type a name from ollama.com", sorted.map((model) => ({
      label: model.id,
      section: model === best ? `Best for your ${memory} GB of memory` : "Others",
      tag: `${model.gigabytes} GB`,
      detail: fits.includes(model) ? model.about : `${model.about} May be too big for this computer.`,
      pick: () => this.#download(entry, model.id),
    })), {
      custom: (text) => ({ label: text, tag: "download this one", detail: "The size shows once it starts. Esc cancels.", pick: () => this.#download(entry, text) }),
    });
  }

  #download(entry: CatalogEntry, model: string): void {
    const gigabytes = (bytes: number) => (bytes / 1e9).toFixed(1);
    const dialog = { kind: "progress" as const, title: `Downloading ${model}`, status: "Starting", ratio: null as number | null };
    this.#open(dialog);
    void this.#during(
      (signal) => new Ollama().pull(model, ({ status, completed, total }) => {
        dialog.ratio = total > 0 ? Math.min(1, completed / total) : null;
        dialog.status = total > 0 ? `${gigabytes(completed)} of ${gigabytes(total)} GB` : status;
      }, signal),
      () => this.#use(connect(entry), entry, model),
      (message) => {
        this.#closeDialog();
        this.#note(`Couldn't download ${model}: ${message}`, "bad");
      },
    );
  }
}

const QUIT_HINT = "Press Ctrl+C again to quit.";
