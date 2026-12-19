import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestContext } from "node:test";
import type { EngineEvent, ProposedAction } from "../src/events.ts";
import type { Message, ToolCall } from "../src/messages.ts";
import type { ModelEvent, ModelRequest, Provider, StopReason } from "../src/provider.ts";
import { Session, type Approval, type SessionOptions } from "../src/session.ts";

export async function project(t: TestContext, files: Record<string, string> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "specialise-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

export interface Turn {
  text?: string;
  calls?: [name: string, input: unknown][];
  stop?: StopReason;
  /** Thrown after the text, as if the connection broke. */
  error?: Error;
  /** Runs before the answer, to act at an exact moment. */
  before?(signal: AbortSignal): unknown;
}

/** Plays back fixed turns and records what it was sent. */
export class ScriptedProvider implements Provider {
  readonly id = "scripted";
  readonly seen: Message[][] = [];
  readonly #turns: Turn[];

  constructor(turns: Turn[]) {
    this.#turns = [...turns];
  }

  async *stream(request: ModelRequest, signal: AbortSignal): AsyncGenerator<ModelEvent> {
    this.seen.push(structuredClone([...request.messages]));
    const turn = this.#turns.shift();
    if (!turn) throw new Error("The script has no more turns.");
    await turn.before?.(signal);
    signal.throwIfAborted();
    if (turn.text) yield { type: "text", text: turn.text };
    if (turn.error) throw turn.error;
    const calls = (turn.calls ?? []).map(([name, input], i): ToolCall => ({ id: `${this.seen.length}-${i}`, name, input }));
    yield {
      type: "done",
      stop: turn.stop ?? (calls.length > 0 ? "tools" : "end"),
      model: request.model,
      usage: null,
      message: { role: "assistant", text: turn.text ?? "", calls },
    };
  }
}

export function start(root: string, turns: Turn[], options: Partial<SessionOptions> = {}) {
  const provider = new ScriptedProvider(turns);
  const events: EngineEvent[] = [];
  const asked: ProposedAction[] = [];
  const session = new Session({
    root, provider, model: "test", retryDelayMs: 1,
    ...options,
    approve: async (proposal, signal, from): Promise<Approval> => {
      asked.push(proposal);
      return options.approve ? options.approve(proposal, signal, from) : "once";
    },
    onEvent: (event) => {
      events.push(event);
      options.onEvent?.(event);
    },
  });
  return { session, provider, events, asked };
}

export const results = (session: Session) =>
  session.history.flatMap((message) => (message.role === "tool" ? message.results : []));

export async function server(
  t: TestContext,
  handle: (request: IncomingMessage, response: ServerResponse, body: any) => void,
): Promise<string> {
  const instance = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    handle(request, response, body === "" ? null : JSON.parse(body));
  });
  await new Promise<void>((resolve) => instance.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    instance.closeAllConnections();
    instance.close();
  });
  return `http://127.0.0.1:${(instance.address() as AddressInfo).port}`;
}

export async function collect(stream: AsyncIterable<ModelEvent>) {
  let text = "";
  for await (const event of stream) {
    if (event.type === "done") return { text, done: event };
    if (event.type === "text") text += event.text;
  }
  throw new Error("No done event");
}
