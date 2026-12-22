/**
 * Builds the npm package "specialise": the command line, the local service with everything it
 * imports, and the dashboard page, with no dependencies to install. The result is out/specialise.tgz.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { parseArgs } from "node:util";
import { build, type Plugin } from "rolldown";

const { values } = parseArgs({ options: { "skip-web": { type: "boolean" } } });
const root = join(import.meta.dirname, "..", "..", "..");
const packages = join(root, "packages");
const out = join(packages, "npm", "out");
const stage = join(out, "package");

if (!values["skip-web"]) execFileSync("npm", ["run", "build", "-w", "@specialise/dashboard", "--", "--logLevel", "error"], { cwd: root, stdio: "inherit" });
const web = join(packages, "dashboard", "web", "dist");
if (!existsSync(join(web, "index.html"))) throw new Error("The dashboard page hasn't been built. Run without --skip-web.");

const own = JSON.parse(await readFile(join(packages, "cli", "package.json"), "utf8")) as { version: string };
await rm(out, { recursive: true, force: true });
await mkdir(stage, { recursive: true });

/** Source that assumes it runs from the repository, changed for the package. Fails if the source moved on. */
function rewrite(file: string, changes: [string | RegExp, string][]): Plugin {
  return {
    name: `rewrite ${file}`,
    transform(code, id) {
      if (!id.endsWith(file.split("/").join(sep))) return null;
      let result = code;
      for (const [from, to] of changes) {
        const next = result.replace(from, () => to);
        if (next === result) throw new Error(`${file} has changed; update packages/npm/scripts/build.ts.`);
        result = next;
      }
      return result;
    },
  };
}

await build({
  platform: "node",
  logLevel: "warn",
  makeAbsoluteExternalsRelative: false, // Keeps the launcher's ./ imports as written.
  external: [/^node:/, /^\.\/specialise-(server|tui)\.mjs$/],
  input: {
    specialise: join(packages, "npm", "src", "launcher.ts"),
    spc: join(packages, "cli", "src", "spc.ts"),
    "specialise-server": join(packages, "dashboard", "server", "main.ts"),
    "specialise-tui": join(packages, "cli", "src", "cli.ts"),
    "search-worker": join(packages, "engine", "src", "tools", "search-worker.ts"),
  },
  transform: { define: { VERSION: JSON.stringify(own.version) } },
  plugins: [
    // The search tool starts a worker from a file next to it, which is a .ts file in the source.
    rewrite("engine/src/tools/search.ts", [['"./search-worker.ts"', '"./search-worker.mjs"']]),
    rewrite("cli/src/cli.ts", [["npm run engine -- [options]", "specialise tui [options]"]]),
    // Bundled into spc.mjs, this would take itself for the file that was run and link spc on every command.
    rewrite("cli/install.ts", [["if (import.meta.main) for (const line of linkSpc()) console.log(line);", ""]]),
    // `spc install` runs the packaged service. The page is already built and npm has linked spc.
    rewrite("cli/src/install/index.ts", [
      [/const main = join\(repo, [^\n]*\n/, 'const main = join(import.meta.dirname, "specialise-server.mjs");\n'],
      [/ {2}for \(const line of linkSpc\(\)\)[\s\S]*?nothing else was changed\."\);\n/, '  if (main.includes(`${"_"}npx`)) throw new Error("Install it first: npm i -g specialise");\n'],
    ]),
  ],
  // One folder, so a file finds its neighbours and ../web from wherever it lands.
  output: { dir: join(stage, "bin"), format: "esm", entryFileNames: "[name].mjs", chunkFileNames: "[name]-[hash].mjs" },
});
for (const name of ["specialise", "spc"]) {
  const file = join(stage, "bin", `${name}.mjs`);
  if (!(await readFile(file, "utf8")).startsWith("#!")) throw new Error(`${name}.mjs has no first line naming node.`);
  await chmod(file, 0o755);
}
await cp(web, join(stage, "web", "dist"), { recursive: true });
await cp(join(packages, "npm", "README.md"), join(stage, "README.md"));
await cp(join(packages, "..", "LICENSE"), join(stage, "LICENSE"));
await writeFile(join(stage, "package.json"), `${JSON.stringify({
  name: "specialise", version: own.version, type: "module",
  description: "Agents that code, deploy and look after your domains, on your computer.",
  keywords: ["agents", "coding-agent", "ai", "dashboard", "deploy", "cli", "claude-code", "opencode"],
  homepage: "https://specialise.sammit-b13.workers.dev",
  repository: { type: "git", url: "git+https://github.com/sam123-gamer/specialise.git" },
  bugs: { url: "https://github.com/sam123-gamer/specialise/issues" },
  license: "MIT",
  engines: { node: ">=24" },
  bin: { specialise: "bin/specialise.mjs", spc: "bin/spc.mjs" },
  files: ["bin", "web"],
}, null, 2)}\n`);

execFileSync("npm", ["pack", "--pack-destination", out, "--loglevel", "error"], { cwd: stage, stdio: "ignore" });
await rename(join(out, `specialise-${own.version}.tgz`), join(out, "specialise.tgz"));
console.log(`Built ${join(out, "specialise.tgz")}`);
