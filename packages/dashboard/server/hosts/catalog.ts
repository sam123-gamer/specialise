import type { HostRole, TokenHelp } from "../../shared/hosts.ts";

export interface Meta {
  id: string;
  name: string;
  roles: HostRole[];
  /** The preferred sign-in. */
  signIn: "cli" | "oauth" | "token";
  /** The tool, what signs it in, and the command that prints a token it officially offers. */
  cli?: { command: string; signInCommand: string; tokenArgs?: string[]; install?: string };
  docs: string;
  why: string;
  token?: TokenHelp;
  dns?: "atomic" | "steps";
  /** Projects, sites or apps can be listed. */
  sites: boolean;
}

const OAUTH = "Its own sign-in for third-party apps needs an app registered by us, so a scoped token is used.";

export const CATALOG: Meta[] = [
  { id: "vercel", name: "Vercel", roles: ["hosting", "dns"], signIn: "token", docs: "https://vercel.com/docs/rest-api", sites: true, dns: "steps",
    why: `The Vercel CLI keeps its login private and doesn't print a token. ${OAUTH}`,
    token: { url: "https://vercel.com/account/tokens", permissions: ["Scope: the team that owns your projects", "Expiration: your choice (a shorter one is safer)"] },
  },
  { id: "cloudflare", name: "Cloudflare", roles: ["hosting", "dns"], signIn: "cli", docs: "https://developers.cloudflare.com/api/", sites: true, dns: "atomic",
    cli: { command: "wrangler", signInCommand: "wrangler login", tokenArgs: ["auth", "token", "--json"] },
    why: "Wrangler prints its sign-in token with `wrangler auth token --json`, which lists Workers and Pages. Its sign-in can't change DNS, so DNS needs a scoped token.",
    token: { url: "https://dash.cloudflare.com/profile/api-tokens", permissions: ["Zone: Zone: Read", "Zone: DNS: Edit", "Account: Workers Scripts: Read", "Account: Cloudflare Pages: Read"] },
  },
  { id: "netlify", name: "Netlify", roles: ["hosting", "dns"], signIn: "token", docs: "https://docs.netlify.com/api/get-started/", sites: true, dns: "steps",
    why: `The Netlify CLI doesn't print its token. ${OAUTH} Netlify has no narrower scope than a personal access token.`,
    token: { url: "https://app.netlify.com/user/applications#personal-access-tokens", permissions: ["Personal access token (Netlify has no per-permission scopes)"] },
  },
  { id: "github", name: "GitHub Pages", roles: ["hosting"], signIn: "cli", docs: "https://docs.github.com/en/rest/pages", sites: true,
    cli: { command: "gh", signInCommand: "gh auth login", tokenArgs: ["auth", "token"] },
    why: "`gh auth token` is the CLI's own way to hand over the token it holds.",
    token: { url: "https://github.com/settings/personal-access-tokens/new", permissions: ["Repository access: the repositories you publish", "Repository permissions: Metadata (read-only)", "Repository permissions: Pages (read-only)"] },
  },
  { id: "fly", name: "Fly.io", roles: ["hosting"], signIn: "cli", docs: "https://fly.io/docs/machines/api/", sites: true,
    cli: { command: "fly", signInCommand: "fly auth login", tokenArgs: ["auth", "token"] },
    why: "`fly auth token` prints the token the CLI holds.",
    token: { url: "https://fly.io/user/personal_access_tokens", permissions: ["A personal access token (read access is enough to list apps)"] },
  },
  { id: "render", name: "Render", roles: ["hosting"], signIn: "token", docs: "https://api-docs.render.com/", sites: true,
    why: `The Render CLI doesn't print its token. ${OAUTH}`,
    token: { url: "https://dashboard.render.com/u/settings#api-keys", permissions: ["An API key (Render keys have the access of your account and no scopes)"] },
  },
  { id: "railway", name: "Railway", roles: ["hosting"], signIn: "token", docs: "https://docs.railway.com/reference/public-api", sites: true,
    why: `The Railway CLI doesn't print its token. ${OAUTH}`,
    token: { url: "https://railway.com/account/tokens", permissions: ["An account token created with no workspace selected (workspace and project tokens can't list projects)"] },
  },
  { id: "digitalocean", name: "DigitalOcean", roles: ["hosting", "dns"], signIn: "token", docs: "https://docs.digitalocean.com/reference/api/", sites: true, dns: "steps",
    cli: { command: "doctl", signInCommand: "doctl auth init" },
    why: `doctl asks you to paste a token and doesn't print it back. ${OAUTH}`,
    token: { url: "https://cloud.digitalocean.com/account/api/tokens", permissions: ["Custom scopes: app: read", "domain: read, create, update, delete", "account: read"] },
  },
  { id: "heroku", name: "Heroku", roles: ["hosting"], signIn: "cli", docs: "https://devcenter.heroku.com/articles/platform-api-reference", sites: true,
    cli: { command: "heroku", signInCommand: "heroku login", tokenArgs: ["auth:token"] },
    why: "`heroku auth:token` prints the CLI's token.",
    token: { url: "https://dashboard.heroku.com/account/applications", permissions: ["An authorization from `heroku authorizations:create -s read-protected` (read access)"] },
  },
  { id: "supabase", name: "Supabase", roles: ["hosting"], signIn: "token", docs: "https://supabase.com/docs/reference/api/introduction", sites: true,
    cli: { command: "supabase", signInCommand: "supabase login" },
    why: `The Supabase CLI stores its token without a command to print it. ${OAUTH}`,
    token: { url: "https://supabase.com/dashboard/account/tokens", permissions: ["An access token (it reaches every project you can open)"] },
  },
  { id: "firebase", name: "Firebase Hosting", roles: ["hosting"], signIn: "cli", docs: "https://firebase.google.com/docs/cli", sites: true,
    cli: { command: "firebase", signInCommand: "firebase login", install: "npm install -g firebase-tools" },
    why: "Only the Firebase CLI is used. It signs in with Google and has no token to hand over, so projects are listed by running the CLI.",
  },
  { id: "surge", name: "Surge", roles: ["hosting"], signIn: "cli", docs: "https://surge.sh/help/", sites: true,
    cli: { command: "surge", signInCommand: "surge login", install: "npm install -g surge" },
    why: "Surge's account is its CLI login. `surge whoami` and `surge list` read it.",
  },
  { id: "porkbun", name: "Porkbun", roles: ["dns", "registrar"], signIn: "token", docs: "https://porkbun.com/api/json/v3/documentation", sites: false, dns: "steps",
    why: "Porkbun has no CLI or sign-in for apps, only an API key with a secret key.",
    token: { url: "https://porkbun.com/account/api", permissions: ["Create an API key, then switch on API Access for each domain", "Paste it as apikey:secretapikey"], secret: "The secret key goes after a colon" },
  },
  { id: "hetzner", name: "Hetzner DNS", roles: ["dns"], signIn: "token", docs: "https://docs.hetzner.cloud/", sites: false, dns: "steps",
    why: "Hetzner's DNS now lives in its Cloud API and uses a project token.",
    token: { url: "https://console.hetzner.cloud/", permissions: ["In the project: Security, API tokens, Read and Write"] },
  },
  { id: "desec", name: "deSEC", roles: ["dns"], signIn: "token", docs: "https://desec.readthedocs.io/en/latest/", sites: false, dns: "steps",
    why: "deSEC only offers tokens.",
    token: { url: "https://desec.io/tokens", permissions: ["A new token with the defaults (it can read and change DNS, not manage tokens)"] },
  },
  { id: "gandi", name: "Gandi", roles: ["dns", "registrar"], signIn: "token", docs: "https://api.gandi.net/docs/livedns/", sites: false, dns: "steps",
    why: "Gandi's own sign-in isn't open to apps, and its CLI isn't maintained. It offers personal access tokens.",
    token: { url: "https://admin.gandi.net/organizations/account/pat", permissions: ["Domain names: See and renew domain names", "Domain names: Manage domain name technical configurations"] },
  },
  { id: "dnsimple", name: "DNSimple", roles: ["dns", "registrar"], signIn: "token", docs: "https://developer.dnsimple.com/v2/", sites: false, dns: "steps",
    why: `DNSimple has no CLI. ${OAUTH}`,
    token: { url: "https://dnsimple.com/user", permissions: ["An account access token (not a user token) for the account with the domains"] },
  },
  { id: "bunny", name: "Bunny DNS", roles: ["dns"], signIn: "token", docs: "https://docs.bunny.net/reference/bunnynet-api-overview", sites: false, dns: "steps",
    why: "Bunny has a single account API key.",
    token: { url: "https://dash.bunny.net/account/api-key", permissions: ["The account API key (Bunny has no narrower scope)"] },
  },
];
