import { DEFAULT_RULES, type KeyStore, type Rule, type Settings } from "@specialise/engine";
import { createApi } from "./api.ts";
import { Chats } from "./chats.ts";
import { Connectors } from "./connectors.ts";
import { Dns } from "./dns.ts";
import { LocalServer } from "./http.ts";
import { Models } from "./models.ts";
import { Services, type ServiceAddresses } from "./services.ts";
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
}

/** Puts the parts together and starts answering. */
export async function startApp(options: AppOptions) {
  const { keys } = options;
  const store = new Store(options.database);
  let server: LocalServer | null = null;
  const broadcast: LocalServer["broadcast"] = (message) => server?.broadcast(message);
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

  server = new LocalServer({
    port: options.port, secret: options.secret, web: options.web,
    api: createApi({ store, chats, models, connectors, services, dns, rules, broadcast, keysSaved: keys.permanent }),
    finishSignIn: (params) => connectors.finishSignIn(params),
  });
  await server.listen();
  connectors.startAll();
  void services.restore();

  const running = server;
  return {
    port: running.port,
    async close() {
      await chats.closeAll();
      await connectors.closeAll();
      await running.close();
      store.close();
    },
  };
}
