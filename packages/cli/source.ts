import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, globSync, readFileSync, renameSync, mkdtempSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Distribute source only. Never include local configuration, databases or build output.
const files = ["LICENSE","index.html","privacy.html","404.html","styles.css","tools.js","engine.js","scenes.js","fonts/anybody.woff2","fonts/schibsted.woff2","package.json","package-lock.json", ...globSync([
  "packages/*/{package,tsconfig}.json", "packages/*/{scripts,src,server,shared,test}/**/*.{ts,swift}",
  "packages/dashboard/web/{index.html,vite.config.ts}", "packages/dashboard/web/src/**/*.{ts,tsx,css,woff2}",
  "packages/desktop/assets/icon.svg", "agents/**/*.{ts,md}", "packages/cli/{README.md,install.ts,source.ts}"
])];
const dir = mkdtempSync(".archive-");
const path = join(dir, "source.zip");
execFileSync("zip", ["-q", "-X", path, ...files]);
renameSync(path, "specialise-source.zip");
rmdirSync(dir);

if (process.argv.includes("--site")) {
  mkdirSync("dist/fonts", { recursive:true });
  for (const name of ["index.html","404.html","privacy.html","social.jpg","styles.css","tools.js","engine.js","scenes.js","fonts/anybody.woff2","fonts/schibsted.woff2","specialise-source.zip"]) {
    copyFileSync(name,join("dist",name));
  }
  // The install-with-npm package, served as /specialise.tgz.
  const packed = "packages/npm/out/specialise.tgz";
  if (!existsSync(packed)) execFileSync("npm", ["run", "pack:npm"], { stdio: "inherit" });
  copyFileSync(packed, join("dist", "specialise.tgz"));
  // The Mac preview is too large to serve and only signed for the computer that built it, so the public page leaves it out.
  const page = readFileSync("index.html","utf8");
  const publicPage = page
    .replace(/\n[^\n]*href="SPECIALISE-mac-arm64\.zip"[^\n]*/, "")
    .replace(/\n\s*<h3>Open the app<\/h3>\n\s*<p>Unzip the Mac preview[\s\S]*?<\/p>/, "");
  if (publicPage.includes("SPECIALISE-mac-arm64")) throw new Error("The public page still links to the Mac preview.");
  writeFileSync(join("dist","index.html"),publicPage);
}
