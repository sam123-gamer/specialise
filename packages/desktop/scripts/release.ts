import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, cpSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "..", "..");
execFileSync("npm", ["run", "app:build"], { cwd: root, stdio: "inherit" });
const app = join(root, "packages", "desktop", "out", `SPECIALISE-darwin-${process.arch}`, "SPECIALISE.app");
const zip = join(root, "SPECIALISE-mac-arm64.zip");
if (process.arch !== "arm64") throw new Error("The landing page expects an Apple Silicon build.");
execFileSync("ditto", ["-c", "-k", "--keepParent", app, zip], { stdio: "inherit" });
execFileSync("npm", ["run", "site:build"], { cwd: root, stdio: "inherit" });
const site = join(root, "dist");
if (!existsSync(site)) mkdirSync(site);
cpSync(zip, join(site, "SPECIALISE-mac-arm64.zip"));
console.log(`Release artifacts in ${site}`);
