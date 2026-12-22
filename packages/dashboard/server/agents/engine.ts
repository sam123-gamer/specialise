import { Session, type Message, type Provider } from "@specialise/engine";
import type { Host, Runner } from "./runner.ts";
import { makeShell, CODING_TOOLS } from "@specialise/engine";

export interface ModelChoice { provider: Provider; model: string; context?: number }

/** Our own engine. The only agent where every step can be paused, guided and undone. */
export class EngineRunner implements Runner {
  readonly #session: Session;

  constructor(host: Host, { provider, model, context }: ModelChoice, history: Message[], save: (history: readonly Message[]) => void) {
    this.#session = new Session({
      root: host.folder, provider, model, history, rules: () => host.rules(),
      tools: [...CODING_TOOLS.map(t => t.spec.name === "run_command" ? makeShell(() => host.shellMode?.() ?? "standard") : t), ...host.tools()],
      ...(context === undefined ? {} : { context }),
      approve: (proposal, signal, from) => host.ask(proposal, signal, from),
      onEvent: (event) => {
        const { seq: _seq, runId: _runId, at: _at, agent, ...body } = event;
        // Every tool call has its result at these two moments, so what's saved can be carried on from.
        if (agent === undefined && (event.type === "run_finished" || (event.type === "state" && event.state === "thinking"))) {
          save(this.#session.history);
        }
        host.emit(body, agent);
      },
    });
  }

  use({ provider, model, context }: ModelChoice): void {
    this.#session.use(provider, model, context);
  }
  send(prompt: string) { return this.#session.send(prompt); }
  steer(text: string, agent?: string) { this.#session.steer(text, agent); }
  pause() { this.#session.pause(); }
  resume() { this.#session.resume(); }
  stop(agent?: string) { this.#session.stop(agent); }
  undo() { return this.#session.undo(); }
  close() { this.#session.stop(); }
}
