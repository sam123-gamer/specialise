#!/usr/bin/env node
/** The `specialise` command of the npm package: the dashboard by default, or the terminal app. */
export {};

const help = `SPECIALISE

Usage: specialise [options]     Start the dashboard and open it in your browser
       specialise tui [options] Work in the terminal (add --help for its options)
       spc --help               Commands for your computer, agents and notes

  --port <number>   Port for the dashboard (default: 10467)
  --data <folder>   Where the dashboard keeps its data
  --no-open         Don't open a browser; print the link instead
  -h, --help        Show this
  -v, --version     Show the version`;

declare const VERSION: string;
const args = process.argv.slice(2);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (Number(process.versions.node.split(".")[0]) < 24) fail("SPECIALISE needs Node.js 24 or newer. Get it from https://nodejs.org");

if (args[0] === "tui") {
  process.argv.splice(2, 1);
  await import("./specialise-tui.mjs");
} else if (args.includes("--help") || args.includes("-h") || args[0] === "help") {
  console.log(help);
} else if (args.includes("--version") || args.includes("-v")) {
  console.log(VERSION);
} else {
  for (let at = 0; at < args.length; at++) {
    const arg = args[at] as string;
    if (arg === "--port" || arg === "--data") {
      if (args[++at] === undefined) fail(`${arg} needs a value.`);
    } else if (arg !== "--no-open" && !/^--(port|data)=/.test(arg)) fail(`Unknown option ${arg}\n\n${help}`);
  }
  await import("./specialise-server.mjs");
}
