#!/usr/bin/env node
import { stripVTControlCharacters } from "node:util";
import { optimizationStats, forget, recall, remember, sharing, withMemory } from "@specialise/engine";
import { run, sweep } from "./saver/index.ts";
import { agents, context, deploy, dns, status } from "./install/commands.ts";
import { confirm, install, uninstall } from "./install/index.ts";

const help = `spc: Specialise

  spc                              Start the interactive agent
  spc --theme light                Open the agent with a light background

Your computer
  spc install [--yes]              Keep the Specialise service running
  spc uninstall                    Stop it and remove it from login. Data stays
  spc status                       Show the service, agents and hosts
  spc deploy [--no-open]           Deploy the current folder in the browser
  spc dns DOMAIN                   Show a domain's DNS records
  spc agent                        List agents and who's signed in
  spc agent codex|claude|gemini TASK  Send a task, with matching notes if enabled
  spc context                      Show this folder's and this device's notes
  spc context add [--device] "note"   Save a note

Fewer tokens
  spc git status                   Run a command with compact stdout
  spc --raw command [args…]        Keep the original terminal and output
  spc --cache git status           Reuse Git snapshots up to 10s old
  spc clear-cache                  Delete saved Git snapshots
  spc init [--yes]                 Set up agents to use spc by themselves
  spc hook AGENT                   Rewrite an agent's command (used by the hooks)
  spc gain                         Show what compact output saved
  spc stats                        Measured bytes and estimates at 4 bytes/token

Notes
  spc remember [--device] "note"   Save for this folder or the whole device
  spc recall [keywords]            Search this folder and device notes
  spc forget ID                    Remove one note
  spc access                       Show automatic sharing settings

spc ask is the same as spc agent with a task.
Use Shared memory in the dashboard to grant or revoke sharing.
Compact mode is for non-interactive commands. Errors are always kept in full.`;

/** The token saver's newer commands, which may not be in this copy yet. */
async function saver(name: "hook" | "init" | "gain", ...args: unknown[]): Promise<void> {
  const loaded: Record<string, unknown> = await import("./saver/index.ts");
  const found = loaded[name];
  if (typeof found !== "function") throw new Error(`spc ${name} is not available yet in this copy.`);
  await found(...args);
}

async function ask(args: string[]) {
  const [agent, ...words] = args;
  if (!agent || !["codex","claude","gemini"].includes(agent) || !words.join(" ").trim()) throw new Error("Use spc agent codex|claude|gemini TASK");
  const prompt = withMemory(agent === "claude" ? "claude-code" : agent, process.cwd(), words.join(" "));
  if (prompt.trimStart().startsWith("-")) throw new Error("Start the task with a word.");
  return run(agent, [agent === "codex" ? "exec" : "-p", prompt], false);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const folder = process.cwd();
  if (!command || ["--theme", "--cwd", "--provider", "--list", "--base-url", "--model"].includes(command)) { await import("./cli.ts"); return; }
  switch (command) {
    case "--help": case "-h": case "help": console.log(help); return;
    case "stats": console.log(JSON.stringify(optimizationStats(),null,2)); return;
    case "clear-cache": sweep(true); return;
    case "--cache": return run(args.shift() ?? "",args,false,true);
    case "access": console.log(sharing()?.join(", ") || "Automatic sharing is off."); return;
    case "remember": {
      const device = args[0] === "--device";
      console.log("Saved #" + remember(device ? "" : folder, args.slice(device ? 1 : 0).join(" ")));
      return;
    }
    case "recall":
      for (const note of recall(folder, args.join(" "))) console.log("#" + note.id, note.folder ? "project" : "device", stripVTControlCharacters(note.body));
      return;
    case "forget":
      if (args.length !== 1 || !Number.isSafeInteger(Number(args[0])) || !forget(Number(args[0]))) throw new Error("No such note.");
      return;
    case "ask": return ask(args);
    case "agent": return args.length ? ask(args) : agents();
    case "status": return status();
    case "deploy": return deploy(folder, args.includes("--no-open"));
    case "dns": return dns(args[0]);
    case "context": return context(folder, args);
    case "install": {
      const yes = args.includes("--yes");
      await install(yes);
      if (await confirm("Also set up your agents to use spc for shorter command output?", yes)) await saver("init", { yes });
      return;
    }
    case "uninstall": return uninstall();
    case "init": return saver("init", { yes: args.includes("--yes") });
    case "hook": {
      if (!args[0]) throw new Error("Use spc hook AGENT");
      return saver("hook", args[0]);
    }
    case "gain": return saver("gain");
    case "--raw": {
      const name = args.shift();
      if (!name) throw new Error("Choose a command.");
      return run(name, args, true);
    }
    default: return run(command, args, false);
  }
}
main().catch((error: Error) => { console.error("spc:", error.message); process.exitCode = 1; });
