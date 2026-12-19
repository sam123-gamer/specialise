/** A plain terminal front end for trying the engine. The desktop app will replace it. */
import { createInterface } from "node:readline/promises";
import { parseArgs, stripVTControlCharacters } from "node:util";
import type { EngineEvent, ProposedAction } from "./events.ts";
import { AnthropicProvider } from "./providers/anthropic.ts";
import { OpenAICompatibleProvider } from "./providers/openai-compatible.ts";
import { Session, type Approval } from "./session.ts";

const HELP = `Usage: npm run engine -- [options]

  --cwd <folder>      Project to work in (default: where you ran this)
  --model <name>      Default: claude-opus-5-5
  --base-url <url>    Use an OpenAI-compatible provider, such as http://127.0.0.1:11434/v1

Keys are read from ANTHROPIC_API_KEY, or SPECIALISE_API_KEY when --base-url is set.
While it works: type to add guidance, or press Ctrl-C to stop.
Between tasks: /undo, /quit`;

const { values } = parseArgs({
  options: {
    cwd: { type: "string", default: process.env.INIT_CWD ?? process.cwd() },
    model: { type: "string", default: "claude-opus-5-5" },
    "base-url": { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});
if (values.help) {
  console.log(HELP);
  process.exit(0);
}

/** Model and file text could otherwise move the cursor and disguise what's being approved. */
const clean = (text: string): string =>
  stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "�");

const key = process.env.SPECIALISE_API_KEY;
const provider = values["base-url"] === undefined
  ? new AnthropicProvider()
  : new OpenAICompatibleProvider({ baseURL: values["base-url"], ...(key === undefined ? {} : { apiKey: key }) });

const terminal = createInterface({ input: process.stdin, output: process.stdout });

async function approve(proposal: ProposedAction, signal: AbortSignal): Promise<Approval> {
  console.log(`\n${proposal.action.toUpperCase()} ${clean(proposal.target)}`);
  if (proposal.preview !== proposal.target) console.log(clean(proposal.preview));
  if (!proposal.reversible) console.log("This can't be undone by SPECIALISE.");
  const answer = await terminal.question("Allow? [y] once, [a] this exact one for the session, [n] no: ", { signal });
  const choice = answer.trim().toLowerCase();
  return choice === "y" ? "once" : choice === "a" ? "session" : "deny";
}

function show(event: EngineEvent): void {
  switch (event.type) {
    case "text": process.stdout.write(clean(event.text)); break;
    case "turn_discarded": console.log("\n[That answer broke off and was discarded]"); break;
    case "retrying": console.log(`\n[${clean(event.reason)} Trying again in ${Math.ceil(event.delayMs / 1000)}s]`); break;
    case "tool_started": console.log(`\n> ${event.proposal.action}: ${clean(event.proposal.target)}`); break;
    case "tool_finished": if (event.isError) console.log(`  ${clean(event.output)}`); break;
    case "model_answered": {
      const { usage, model } = event;
      console.log(usage
        ? `\n[${clean(model)}: ${usage.input + usage.cacheRead + usage.cacheWrite} tokens in, ${usage.output} out]`
        : `\n[${clean(model)}: usage not reported]`);
      break;
    }
    case "run_finished": console.log(`[${event.status}${event.detail ? `: ${clean(event.detail)}` : ""}]`); break;
  }
}

const session = new Session({ root: values.cwd, provider, model: values.model, approve, onEvent: show });
let busy = false;
const closed = new AbortController();
terminal.on("close", () => {
  closed.abort();
  session.stop();
});
terminal.on("SIGINT", () => (busy ? session.stop() : terminal.close()));
terminal.on("line", (line) => {
  if (busy && line.trim() !== "") session.steer(line);
});

console.log(`Working in ${values.cwd} with ${values.model}. Type /quit to leave.`);
for (;;) {
  let prompt: string;
  try {
    prompt = (await terminal.question("\n> ", { signal: closed.signal })).trim();
  } catch {
    break; // Input closed.
  }
  if (prompt === "/quit") break;
  if (prompt === "") continue;
  if (prompt === "/undo") {
    const { restored, skipped } = await session.undo();
    console.log(restored.length > 0 ? `Put back: ${restored.join(", ")}` : "Nothing to undo.");
    if (skipped.length > 0) console.log(`Left alone because they changed since: ${skipped.join(", ")}`);
    continue;
  }
  busy = true;
  await session.send(prompt);
  busy = false;
}
terminal.close();
