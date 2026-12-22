/** The `spc` commands that ask the running service. */
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { dataFolder, findService, list, NOT_RUNNING, record, type Service } from "../service.ts";

/** Names from outside accounts can carry terminal control codes. */
const clean = (value: unknown) => stripVTControlCharacters(String(value ?? "")).replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");

async function running(): Promise<Service> {
  const service = await findService();
  if (!service) throw new Error(NOT_RUNNING);
  return service;
}

export async function status(): Promise<void> {
  const service = await findService();
  if (!service) {
    console.log("Service: not running. Open the SPECIALISE app, run specialise, or run spc install to keep it running.");
    process.exitCode = 1;
    return;
  }
  console.log(`Service: running on port ${service.port} (version ${clean(service.version)})`);
  const [signIns, hosts] = await Promise.all([service.call("signIns"), service.call("hosts")]);
  console.log(`Signed-in agents: ${list(signIns).filter((one) => one.kind === "agent" && one.signedIn === true).length}`);
  console.log(`Connected hosts: ${list(hosts).filter((one) => one.connected === true).length}`);
}

export async function agents(): Promise<void> {
  const service = await running();
  const [found, signIns] = await Promise.all([service.call("agents").then(list), service.call("signIns").then(list)]);
  const known = signIns.filter((one) => one.kind === "agent");
  for (const one of known) {
    const state = one.signedIn === true ? "signed in" : one.installed === true ? "not signed in" : "not installed";
    console.log(`${clean(one.name)}: ${state}${one.signedIn === true && one.account ? `, ${clean(one.account)}` : ""}${one.signedIn === true ? `. ${clean(one.billing)}` : ""}`);
  }
  const others = found.filter((one) => one.installed === true && !known.some((other) => other.id === one.id || other.name === one.name));
  for (const one of others) console.log(`${clean(one.name)}: installed`);
}

/** Tells the service this is a project, which it needs before reading or saving its notes. */
async function project(service: Service, folder: string): Promise<string> {
  return String(record(await service.call("addProject", { path: folder })).path);
}

export async function context(folder: string, args: string[]): Promise<void> {
  const service = await running();
  const [action, ...rest] = args;
  if (action === "add") {
    const device = rest[0] === "--device";
    const body = rest.slice(device ? 1 : 0).join(" ");
    console.log("Saved #" + clean(await service.call("remember", { folder: device ? "" : await project(service, folder), body })));
    return;
  }
  if (action !== undefined) throw new Error('Use spc context, or spc context add "note"');
  // The home folder can't be a project, but the device's notes still show there.
  const path = await project(service, folder).catch((error: Error) => {
    console.log(`Showing device notes only. ${error.message}`);
    return "";
  });
  const notes = list(await service.call("recall", { folder: path, query: "" }));
  if (!notes.length) console.log('No notes yet. Add one with spc context add "note"');
  for (const note of notes) console.log(`#${clean(note.id)} ${note.folder ? "folder" : "device"}: ${clean(note.body)}`);
}

export async function dns(domain: string | undefined): Promise<void> {
  if (!domain) throw new Error("Use spc dns DOMAIN");
  const wanted = domain.toLowerCase().replace(/\.$/, "");
  const service = await running();
  const reply = record(await service.call("hostZones"));
  const zones = list(reply.zones).filter((zone) => wanted === String(zone.name).toLowerCase() || wanted.endsWith("." + String(zone.name).toLowerCase()));
  for (const failed of list(reply.errors)) console.error(`${clean(failed.provider)}: ${clean(failed.message)}`);
  if (!zones.length) throw new Error(`No connected account has a zone for ${wanted}. Connect one on the Connections page.`);
  for (const zone of zones) {
    console.log(`${clean(zone.name)} on ${clean(zone.providerName)}`);
    const all = list(record(await service.call("hostRecords", { zoneId: zone.id })).records);
    // A name below the zone shows only its own records.
    const shown = wanted === String(zone.name).toLowerCase() ? all : all.filter((one) => String(one.name).toLowerCase() === wanted);
    if (!shown.length) console.log("  no records");
    for (const one of shown) console.log(`  ${clean(one.type).padEnd(6)} ${clean(one.name)}  ${clean(one.content)}${one.proxied === true ? "  (proxied)" : ""}`);
  }
}

/** Opens a private page that jumps to the link, so the secret never shows in another user's process list. */
async function open(link: string): Promise<void> {
  const folder = dataFolder();
  const page = join(folder, `open-${process.pid}.html`);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(page, `<!doctype html><meta charset="utf-8"><title>SPECIALISE</title><script>location.replace(${JSON.stringify(link).replace(/</g, "\\u003c")})</script>`, { mode: 0o600 });
  try {
    await new Promise<void>((resolve, reject) => execFile("/usr/bin/open", [page], { timeout: 15_000 }, (error) => error ? reject(error) : resolve()));
    await new Promise((resolve) => setTimeout(resolve, 5000)); // The browser needs a moment to read it.
  } finally {
    await rm(page, { force: true });
  }
}

export async function deploy(folder: string, noOpen: boolean): Promise<void> {
  const service = await running();
  const session = record(await service.call("startDeploySession", { folder: await project(service, folder) }));
  const link = await service.link(String(session.path));
  if (!noOpen && process.platform === "darwin") {
    console.log("Opening the deploy page. Finish in the browser.");
    await open(link);
  } else console.log(`Finish in the browser. Don't share this link:\n\n  ${link}`);
}
