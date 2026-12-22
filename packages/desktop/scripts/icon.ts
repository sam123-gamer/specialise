/** Makes build/icon.icns from assets/icon.svg with the Mac's own tools: swiftc, AppKit and iconutil. */
import { execFileSync } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

const desktop = join(import.meta.dirname, "..");
const build = join(desktop, "build");
const set = join(build, "icon.iconset");
const renderer = join(build, "render-icon");

export async function makeIcon(): Promise<string> {
  await rm(set, { recursive: true, force: true });
  await mkdir(set, { recursive: true });
  execFileSync("swiftc", ["-O", join(desktop, "scripts", "render-icon.swift"), "-o", renderer], { stdio: "inherit" });
  for (const points of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const name = `icon_${points}x${points}${scale === 2 ? "@2x" : ""}.png`;
      execFileSync(renderer, [join(desktop, "assets", "icon.svg"), join(set, name), String(points * scale)]);
    }
  }
  const icon = join(build, "icon.icns");
  execFileSync("iconutil", ["-c", "icns", set, "-o", icon]);
  return icon;
}

if (import.meta.main) console.log(`Made ${await makeIcon()}`);
