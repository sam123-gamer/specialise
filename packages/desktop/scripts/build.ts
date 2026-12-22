/**
 * Bundles the app into build/app: the window's process, its preload, the local service with
 * everything it imports, and the dashboard page. Electron runs it as it is, with no node_modules.
 */
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { build, type Plugin } from "rolldown";

const { values } = parseArgs({ options: { "skip-web": { type: "boolean" } } });
const desktop = join(import.meta.dirname, "..");
const root = join(desktop, "..", "..");
const dashboard = join(root, "packages", "dashboard");
const engine = join(root, "packages", "engine");
const out = join(desktop, "build", "app");

if (!values["skip-web"]) execFileSync("npm", ["run", "build", "-w", "@specialise/dashboard", "--", "--logLevel", "error"], { cwd: root, stdio: "inherit" });
const web = join(dashboard, "web", "dist");
if (!existsSync(join(web, "index.html"))) throw new Error("The dashboard page hasn't been built. Run without --skip-web.");

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

// The search tool starts a worker from a file next to it, which is a .ts file in the source.
const workerAddress: Plugin = {
  name: "search-worker-address",
  transform(code, id) {
    if (!id.endsWith(join("tools", "search.ts"))) return null;
    if (!code.includes('"./search-worker.ts"')) throw new Error("The search worker's address has changed; update scripts/build.ts.");
    return code.replace('"./search-worker.ts"', '"./search-worker.mjs"');
  },
};

const common = { platform: "node" as const, logLevel: "warn" as const, external: ["electron", /^node:/] };
await build({ ...common, input: join(desktop, "src", "main.ts"), output: { file: join(out, "main.mjs"), format: "esm" } });
// A sandboxed preload can't be a module.
await build({ ...common, input: join(desktop, "src", "preload.ts"), output: { file: join(out, "preload.cjs"), format: "cjs" } });
await build({
  ...common,
  input: { service: join(desktop, "src", "service.ts"), "search-worker": join(engine, "src", "tools", "search-worker.ts") },
  plugins: [workerAddress],
  output: { dir: join(out, "service"), format: "esm", entryFileNames: "[name].mjs", chunkFileNames: "chunks/[name]-[hash].mjs" },
});
await cp(web, join(out, "web"), { recursive: true });

const own = JSON.parse(await readFile(join(desktop, "package.json"), "utf8")) as { version: string };
const electron = JSON.parse(await readFile(join(root, "node_modules", "electron", "package.json"), "utf8")) as { version: string };
await writeFile(join(out, "package.json"), `${JSON.stringify({
  name: "specialise", productName: "SPECIALISE", version: own.version, private: true, main: "main.mjs",
  description: "Agents that code, deploy and look after your domains, on your Mac.",
  devDependencies: { electron: electron.version },
}, null, 2)}\n`);
console.log(`Built ${out}`);
