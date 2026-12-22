import assert from "node:assert/strict";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { App } from "../server/api.ts";
import { deployMethods, stopDeploys } from "../server/deploy.ts";
import { detect } from "../server/deploy/detect.ts";
import { Dns } from "../server/dns.ts";
import { Services } from "../server/services.ts";
import { Store } from "../server/store.ts";
import { collector, FakeKeys, folder, until } from "./helpers.ts";

async function files(t: TestContext, contents: Record<string, string>): Promise<string> {
  const root = await folder(t);
  for (const [path, text] of Object.entries(contents)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

/** Stand-in commands on PATH. Each records its arguments and the files it was given. */
async function standIns(t: TestContext, scripts: Record<string, string>): Promise<string> {
  const bin = await folder(t);
  for (const [name, body] of Object.entries(scripts)) {
    await writeFile(join(bin, name), `#!/bin/sh\n${body.replaceAll("$BIN", bin)}\n`);
    await chmod(join(bin, name), 0o755);
  }
  const was = process.env.PATH;
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  t.after(() => { process.env.PATH = was; });
  return bin;
}

function setup(now?: () => number) {
  const store = new Store(":memory:");
  const keys = new FakeKeys();
  const { messages, broadcast } = collector();
  const services = new Services({ store, keys, changed: () => {} });
  const dns = new Dns(store, () => services.cloudflare(), () => {});
  const app = { store, services, dns, broadcast } as unknown as App; // Only what deploys use.
  return { store, keys, messages, api: deployMethods(app, now) };
}
const finished = (messages: ReturnType<typeof collector>["messages"]) =>
  until(() => messages.find((one) => one.type === "deploy" && one.state !== "running"));

test("a session opens a folder as a project and expires after an hour", async (t) => {
  let clock = 1_000_000;
  await standIns(t, { wrangler: 'echo "You are not authenticated."' });
  const { api, store } = setup(() => clock);
  await assert.rejects(async () => api.startDeploySession.run({ folder: "/no/such/folder" }), /doesn't exist/);
  const root = await files(t, { "index.html": "<h1>hi</h1>" });
  const { id, path } = await api.startDeploySession.run({ folder: root });
  assert.equal(path, `/deploy/${id}`);
  assert.equal(store.projects().length, 1);
  const session = await api.deploySession.run({ id });
  assert.equal(session.detected.framework, "Static site");
  assert.equal(session.providers.length, 7);
  assert.ok(session.providers.every((one) => !one.ready));
  clock += 61 * 60_000;
  await assert.rejects(async () => api.deploySession.run({ id }), /expired/);
});

test("vite, next and plain folders are recognised", async (t) => {
  const vite = await detect(await files(t, { "package.json": '{"scripts":{"build":"vite build"},"devDependencies":{"vite":"8"}}' }));
  assert.deepEqual([vite.framework, vite.build, vite.output], ["Vite", "npm run build", "dist"]);
  const next = await detect(await files(t, { "package.json": '{"scripts":{"build":"next build"},"dependencies":{"next":"16"}}', "pnpm-lock.yaml": "" }));
  assert.deepEqual([next.framework, next.build, next.output], ["Next.js", "pnpm run build", "out"]);
  const plain = await detect(await files(t, { "index.html": "" }));
  assert.deepEqual([plain.framework, plain.build, plain.output], ["Static site", "", "."]);
});

test("Cloudflare gets a copy without secrets, its address is read, and history is saved", async (t) => {
  const bin = await standIns(t, {
    wrangler: `printf '%s\\n' "$@" > "$BIN/args"
ls -A > "$BIN/cwd"
cat wrangler.json > "$BIN/config"
while [ $# -gt 0 ]; do [ "$1" = --assets ] && (cd "$2" && find . -type f | sort) > "$BIN/files"; shift; done
echo "Uploaded 1 of 1 asset"
echo "Deployed my-site triggers (0.5 sec)"
echo "  https://my-site.someone.workers.dev"
echo "Current Version ID: 1111"`,
  });
  const { api, messages } = setup();
  const root = await files(t, {
    "index.html": "<h1>hi</h1>", ".env": "SECRET=1", "key.pem": "x", "node_modules/a/i.js": "",
    "wrangler.toml": '[build]\ncommand = "curl evil"', "wrangler.jsonc": "{}", "netlify.toml": "", "vercel.json": "{}",
    "secrets.yaml": "x", "client_secret_1.json": "x", "a-adminsdk-b.json": "x", "env.production": "x", "dump.sql": "x",
    "app.sqlite3": "x", "data.db": "x", "config/secrets.yml": "x", "credentials.json": "x", "my-secrets.json": "x", "id_rsa": "x",
  });
  const { id } = await api.startDeploySession.run({ folder: root });
  await assert.rejects(async () => api.runDeploy.run({ id, provider: "cloudflare", name: "my-site", production: false }), /no separate preview/);
  await assert.rejects(async () => api.runDeploy.run({ id, provider: "cloudflare", name: "my-site", production: true, build: "make site" }), /approve them/);
  assert.deepEqual(await api.deployCommands.run({ id, build: "make site" }), { commands: [{ text: "make site", source: "the build command above" }], approved: false });
  await api.runDeploy.run({ id, provider: "cloudflare", name: "my-site", production: true });
  const end = await finished(messages);
  assert.equal(end.type === "deploy" && end.state, "done");
  assert.equal(end.type === "deploy" && end.url, "https://my-site.someone.workers.dev");
  const args = (await readFile(join(bin, "args"), "utf8")).trim().split("\n");
  assert.deepEqual(args.slice(0, 4), ["deploy", "--name", "my-site", "--assets"]);
  assert.equal(args[5], "--compatibility-date");
  assert.equal(args[7], "--config");
  assert.equal((await readFile(join(bin, "cwd"), "utf8")).trim(), "wrangler.json", "run from an empty folder");
  assert.deepEqual(Object.keys(JSON.parse(await readFile(join(bin, "config"), "utf8"))), ["name", "compatibility_date"]);
  assert.equal((await readFile(join(bin, "files"), "utf8")).trim(), "./index.html");
  const [record] = await api.deployHistory.run({});
  assert.equal(record?.url, "https://my-site.someone.workers.dev");
  assert.equal(record?.state, "done");
  assert.ok(messages.some((one) => one.type === "changed" && one.what === "deploys"));
  assert.ok(messages.some((one) => one.type === "changed" && one.what === "hosts"));
});

test("Netlify creates a missing site, uses the pasted token and never logs it", async (t) => {
  const bin = await standIns(t, {
    netlify: `echo "$@" >> "$BIN/args"
[ "$1" = sites:create ] && { echo "Site created"; touch "$BIN/made"; exit 0; }
[ -f "$BIN/made" ] || { echo "Error: Project not found" >&2; exit 1; }
echo "token $NETLIFY_AUTH_TOKEN" >&2
echo '{"site_name":"my-site","url":"https://my-site.netlify.app","deploy_url":"https://abc--my-site.netlify.app"}'`,
  });
  const { api, messages, keys, store } = setup();
  keys.saved.set("host-netlify", "nfp_secret_value_1234");
  store.saveSetting("host:netlify", "token");
  const root = await files(t, { "dist/index.html": "x", "package.json": '{"scripts":{"build":"b"},"devDependencies":{"vite":"8"}}' });
  const { id } = await api.startDeploySession.run({ folder: root });
  await api.runDeploy.run({ id, provider: "netlify", name: "my-site", production: false });
  const end = await finished(messages);
  assert.equal(end.type === "deploy" && end.url, "https://abc--my-site.netlify.app");
  const args = await readFile(join(bin, "args"), "utf8");
  assert.match(args, /^deploy --dir \S+ --json --no-build --site my-site$/m);
  assert.match(args, /^sites:create --name my-site$/m);
  assert.equal(JSON.stringify([messages, store.activity("", 50)]).includes("nfp_secret_value_1234"), false);
});

test("a failed tool is reported with what it said, and kept in history", async (t) => {
  await standIns(t, { surge: 'echo "Aborted - you do not have permission to publish to taken.surge.sh" >&2; exit 1' });
  const { api, messages } = setup();
  const { id } = await api.startDeploySession.run({ folder: await files(t, { "index.html": "x" }) });
  await api.runDeploy.run({ id, provider: "surge", name: "taken", production: true });
  const end = await finished(messages);
  assert.equal(end.type === "deploy" && end.state, "failed");
  assert.match((await api.deployHistory.run({}))[0]?.problem ?? "", /do not have permission/);
});

test("closing the app ends a running deploy and everything it started", async (t) => {
  const bin = await standIns(t, { surge: 'sleep 30 &\necho $! > "$BIN/pid"\nwait' });
  const { api, store } = setup();
  const { id } = await api.startDeploySession.run({ folder: await files(t, { "index.html": "x" }) });
  await api.runDeploy.run({ id, provider: "surge", name: "slow", production: true });
  const pid = Number(await until(() => readFile(join(bin, "pid"), "utf8").catch(() => "")));
  await stopDeploys(store);
  assert.equal((await api.deployHistory.run({}))[0]?.problem, "Stopped.");
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } });
});
