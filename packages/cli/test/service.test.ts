import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startApp } from "../../dashboard/server/app.ts";
import { LABEL, plist, systemdUnit } from "../src/install/index.ts";
import { findService } from "../src/service.ts";

test("spc reaches the running service with its own key, and only for what's allowed", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "spc-service-"));
  const before = { data: process.env.XDG_DATA_HOME, config: process.env.XDG_CONFIG_HOME };
  process.env.XDG_DATA_HOME = home;
  process.env.XDG_CONFIG_HOME = home;
  await mkdir(join(home, "web"));
  await writeFile(join(home, "web/index.html"), "<title>page</title>");
  const folder = join(home, "specialise");
  const app = await startApp({
    database: join(folder, "app.db"), settings: { connected: [], values: {} }, settingsPath: join(home, "settings.json"),
    keys: { permanent: false, get: async () => undefined, set: async () => {}, remove: async () => {} },
    port: 0, secret: "page-secret", web: join(home, "web"), serviceFolder: folder, printMail: () => {},
  });
  let open = true;
  const close = async () => { if (open) { open = false; await app.close(); } };
  t.after(async () => {
    await close();
    for (const [name, value] of [["XDG_DATA_HOME", before.data], ["XDG_CONFIG_HOME", before.config]] as const) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await rm(home, { recursive: true, force: true });
  });

  const file = join(folder, "service.json");
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const info = JSON.parse(await readFile(file, "utf8")) as { port: number; pid: number; cliKey: string };
  assert.deepEqual([info.port, info.pid], [app.port, process.pid]);

  const url = `http://127.0.0.1:${app.port}`;
  const call = (name: string, key: string, headers: Record<string, string> = {}) =>
    fetch(`${url}/cli/call/${name}`, { method: "POST", headers: { authorization: `Bearer ${key}`, ...headers }, body: "{}" });
  assert.equal((await call("overview", "wrong")).status, 401);
  assert.equal((await call("overview", "page-secret")).status, 401);
  assert.equal((await call("overview", info.cliKey, { origin: "https://evil.example" })).status, 403);
  for (const name of ["applyDns", "rules", "constructor"]) assert.equal((await call(name, info.cliKey)).status, 403);
  assert.equal((await call("overview", info.cliKey)).status, 200);
  // The CLI key is no use to the page's API.
  assert.equal((await fetch(`${url}/api/overview`, { method: "POST", headers: { authorization: `Bearer ${info.cliKey}` }, body: "{}" })).status, 401);

  const service = await findService(folder);
  assert.ok(service);
  const link = await service.link("/deploy/abc-1");
  assert.match(link, new RegExp(`^${url}/deploy/abc-1#ticket=[\\w-]{20,}$`));
  assert.ok(!link.includes("page-secret"), "the launch secret never goes into a link");
  await assert.rejects(service.link("//evil.example"), /isn't a page/);
  await assert.rejects(service.call("saveRules"), /isn't allowed/);

  await close();
  await assert.rejects(stat(file), { code: "ENOENT" });
  assert.equal(await findService(folder), null);
});

test("closing leaves another copy's service.json alone", async (t) => {
  const { removeServiceFile, writeServiceFile } = await import("../../dashboard/server/cli-bridge.ts");
  const folder = await mkdtemp(join(tmpdir(), "spc-service-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeServiceFile(folder, 1, "newer");
  await removeServiceFile(folder, "older");
  assert.match(await readFile(join(folder, "service.json"), "utf8"), /newer/);
});

test("the background service definitions", () => {
  const text = plist({ node: "/opt/node", main: "/a & b/main.ts", logs: "/logs", env: { PATH: "/bin" } });
  assert.match(text, new RegExp(LABEL.replaceAll(".", "\\.")));
  assert.match(text, /<array><string>\/opt\/node<\/string><string>\/a &#38; b\/main\.ts<\/string><string>--no-open<\/string><\/array>/);
  assert.match(text, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(text, /<dict><key>Crashed<\/key><true\/><\/dict>/);
  assert.match(text, /SPECIALISE_SERVICE<\/key><string>1</);
  assert.match(text, /\/logs\/service\.error\.log/);
  assert.match(systemdUnit("/opt/node", "/main.ts"), /ExecStart="\/opt\/node" "\/main\.ts" --no-open/);
});
