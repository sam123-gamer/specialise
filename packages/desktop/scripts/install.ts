import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..", "..");
execFileSync("npm", ["run", "app:build"], { cwd: root, stdio: "inherit" });
const source = join(root, "packages", "desktop", "out", `SPECIALISE-darwin-${process.arch}`, "SPECIALISE.app");
const directory = join(homedir(), "Applications");
mkdirSync(directory, { recursive: true });
const target = join(directory, "SPECIALISE.app");

const staging = join(directory, ".SPECIALISE-installing.app");
if (existsSync(staging)) throw new Error(`Incomplete installation at ${staging}. Review it before retrying.`);
execFileSync("ditto", [source, staging], { stdio: "inherit" });
execFileSync("codesign", ["--verify", "--deep", "--strict", staging]);
const backup = join(directory, "SPECIALISE.previous.app");
if (existsSync(backup)) throw new Error(`Previous build at ${backup}. Move it before updating.`);
if (existsSync(target)) renameSync(target, backup);
try { renameSync(staging, target); }
catch (error) { if (existsSync(backup)) renameSync(backup, target); throw error; }
console.log(`Installed ${target}. Open it from Finder or Spotlight.`);
if (existsSync(backup)) console.log(`Previous build retained at ${backup} for rollback.`);
