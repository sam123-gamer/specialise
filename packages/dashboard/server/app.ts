import { dirname, join } from "node:path";
import type { Email } from "@specialise/accounts";
import { DEFAULT_RULES, type KeyStore, type Rule, type Settings } from "@specialise/engine";
import { createAccounts } from "./account.ts";
import { createApi } from "./api.ts";
import { Chats } from "./chats.ts";
import { createCliBridge, removeServiceFile, serviceFolder, writeServiceFile } from "./cli-bridge.ts";
import { Connectors } from "./connectors.ts";
import { stopDeploys } from "./deploy.ts";
import { Dns } from "./dns.ts";
import { LocalServer } from "./http.ts";
import { Models } from "./models.ts";
import { PhoneServer } from "./phone.ts";
import { Services, type ServiceAddresses } from "./services.ts";
import { configureSignins, finishOpenRouter } from "./signins.ts";
import { Store } from "./store.ts";
import { serviceTools } from "./tools.ts";

export interface AppOptions {
  database: string;
  keys: KeyStore;
  settings: Settings;
  settingsPath: string;
  port: number;
  secret: string;
  web: string;
  /** Other addresses for Vercel and Cloudflare, for tests. */
  addresses?: ServiceAddresses;
  /** Where service.json goes, for `spc` to find the service. Tests set their own. */
  serviceFolder?: string;
  /** Where emails go before email is set up. Tests read codes from here. */
  printMail?(email: Email, code?: string): void;
}

/** Puts the parts together and starts answering. */
export async function startApp(options: AppOptions) {
  const { keys } = options;
  const store = new Store(options.database);
  const account = await createAccounts({
    database: options.database === ":memory:" ? ":memory:" : join(dirname(options.database), "accounts.db"),
    keys, store, ...(options.printMail ? { print: options.printMail } : {}),
  });
  let server: LocalServer | null = null;
  const phone: PhoneServer = new PhoneServer({
    store, database: options.database, api: () => api, signedIn: (session) => account.accounts.session(session) !== null,
  });
  const broadcast: LocalServer["broadcast"] = (message) => { server?.broadcast(message); phone.broadcast(message); };
  const changed = (what: "connections" | "connectors" | "dns" | "deploys") => broadcast({ type: "changed", what });

  const models = new Models({ store, keys, settings: options.settings, settingsPath: options.settingsPath });
  const connectors = new Connectors({
    store, keys, changed: () => changed("connectors"),
    redirectUrl: () => `http://127.0.0.1:${server?.port ?? options.port}/oauth/callback`,
  });
  const services = new Services({ store, keys, changed, ...(options.addresses ? { addresses: options.addresses } : {}) });
  const dns = new Dns(store, () => services.cloudflare(), () => changed("dns"));
  const rules = (): readonly Rule[] => [...DEFAULT_RULES, ...store.setting<Rule[]>("rules", [])];
  const chats = new Chats({
    store, broadcast, rules, model: (provider, model) => models.choice(provider, model),
    tools: (chat) => [...serviceTools(services, dns, chat), ...connectors.tools()],
  });

  const api = createApi({ store, chats, models, connectors, services, dns, rules, broadcast, keysSaved: keys.permanent, account, phone });
  const cli = createCliBridge({ api, secret: options.secret, port: () => server?.port ?? options.port, log: (title) => store.log("cli", title) });
  // Under `node --test`, only write where a test asks, never over the real file.
  const found = options.serviceFolder ?? (process.env.NODE_TEST_CONTEXT ? null : serviceFolder());

  server = new LocalServer({
    port: options.port, secret: options.secret, web: options.web, api, cli: cli.handle,
    finishSignIn: (params) => connectors.finishSignIn(params),
    finishOpenRouter,
    signedIn: (session) => account.accounts.session(session) !== null,
  });
  await server.listen();
  // Without it only paired phones are affected, so the service still starts.
  if (store.setting("phoneAccess", false)) await phone.start().catch((error: Error) => console.error("Phones can't connect:", error.message));
  // Without the file only `spc` is affected, so the service still starts.
  if (found) await writeServiceFile(found, server.port, cli.key).catch((error: Error) => console.error("spc can't find this service:", error.message));
  configureSignins({ base: () => `http://127.0.0.1:${server?.port ?? options.port}` });
  connectors.startAll();
  void services.restore();

  const running = server;
  return {
    port: running.port,
    async close() {
      if (found) await removeServiceFile(found, cli.key).catch(() => {});
      await chats.closeAll();
      await stopDeploys(store);
      await connectors.closeAll();
      await phone.close();
      await running.close();
      store.close();
      account.close();
    },
  };
}
