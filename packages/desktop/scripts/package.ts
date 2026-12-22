/**
 * Turns build/app into out/SPECIALISE-darwin-<arch>/SPECIALISE.app: packs it into an asar archive,
 * turns off the Electron features the app doesn't use, and signs it ad hoc (not notarised).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { flipFuses, FuseV1Options, FuseVersion } from "@electron/fuses";
import { packager } from "@electron/packager";
import { makeIcon } from "./icon.ts";

const desktop = join(import.meta.dirname, "..");
const root = join(desktop, "..", "..");
const app = join(desktop, "build", "app");
if (!existsSync(join(app, "main.mjs"))) throw new Error("Run node scripts/build.ts first.");

const { version } = JSON.parse(await readFile(join(root, "node_modules", "electron", "package.json"), "utf8")) as { version: string };
const arch = process.arch === "arm64" ? "arm64" : "x64";
const icon = await makeIcon();

const [folder] = await packager({
  dir: app, out: join(desktop, "out"), overwrite: true, platform: "darwin", arch, electronVersion: version,
  name: "SPECIALISE", executableName: "SPECIALISE", appBundleId: "dev.specialise.desktop", icon,
  appCategoryType: "public.app-category.developer-tools", darwinDarkModeSupport: true,
  appCopyright: "SPECIALISE", asar: true, prune: false, junk: true, quiet: true,
  extendInfo: { LSMinimumSystemVersion: "12.0", NSHumanReadableCopyright: "Runs on this Mac." },
});
if (folder === undefined) throw new Error("The packager made nothing.");
const bundle = join(folder, "SPECIALISE.app");

// Electron's template declares camera, microphone and Bluetooth use. The app never asks for them, so the strings go,
// from the app and from its helper apps.
const unused = ["NSCameraUsageDescription", "NSMicrophoneUsageDescription", "NSBluetoothAlwaysUsageDescription", "NSBluetoothPeripheralUsageDescription"];
const frameworks = join(bundle, "Contents", "Frameworks");
const plists = [join(bundle, "Contents", "Info.plist"), ...readdirSync(frameworks).filter((name) => name.endsWith(".app")).map((name) => join(frameworks, name, "Contents", "Info.plist"))];
for (const plist of plists) {
  for (const key of unused) {
    try {
      execFileSync("plutil", ["-remove", key, plist], { stdio: "ignore" });
    } catch {
      // Not in this plist.
    }
  }
}

await flipFuses(bundle, {
  version: FuseVersion.V1,
  resetAdHocDarwinSignature: true,
  // The app can't be used as a plain Node, or be told to load other code through the environment or a debugger.
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  // Only the app's own archive runs, and only if it hasn't been changed since it was packed.
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
});

// Ad hoc: runs on this Mac. Gatekeeper will stop copies downloaded elsewhere, as it isn't notarised.
execFileSync("codesign", ["--force", "--deep", "--sign", "-", bundle], { stdio: "inherit" });
execFileSync("codesign", ["--verify", "--deep", "--strict", bundle], { stdio: "inherit" });
console.log(`Built ${bundle}`);
