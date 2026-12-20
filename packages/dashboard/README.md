# SPECIALISE dashboard

The control centre, running on your own computer. Needs Node 24 or newer, on macOS or Linux.

```bash
npm install
```

```bash
npm run dashboard
```

On a Mac it opens by itself. Otherwise, open the link it shows. Each launch makes a new private link, so don't share it.

## What you can do

| Page | Does |
|---|---|
| **Dashboard** | Daily numbers and charts. Start a task, and see, pause or stop every agent and sub-agent |
| **Needs you** | Every question from every agent, with the exact change or command |
| **Deploys** | Vercel: deploy, promote, roll back, build logs, domains and variables |
| **Domains** | Cloudflare: edit DNS as a draft, review it, apply it, undo it. Lists Workers and Pages |
| **Connections** | Models, agents, Vercel, Cloudflare and connectors |
| **Rules** | What agents may do alone, must ask about, or may never do |
| **History** | What was asked, allowed and changed |

## Look

White, black and one blue, with a light and a dark theme. The sliders icon at the top right changes the theme and turns the adaptive pointer on or off. Command K searches pages and chats.

Colours live in `web/src/styles/tokens.css`. Blue means you can act on something or it's happening now. Red is only for failures and deleting.

## Connections

- **Models:** every provider in the engine's catalogue, Claude, local models, or any OpenAI-compatible address. Shared with the terminal app.
- **Agents:** Claude Code, and any of nine others that speak the Agent Client Protocol, such as OpenCode, Codex and Gemini CLI. They use your own sign-in.
- **Vercel and Cloudflare:** an access token for each.
- **Connectors:** any MCP server, by web address or command. Signing in on a service's website works too. The SPECIALISE agent and Claude Code can use them.

## How it fits together

| Folder | Job |
|---|---|
| `server/` | The local service. Runs agents, keeps history, talks to outside services |
| `server/agents/` | One adapter per kind of agent. All report the engine's events |
| `shared/` | The types both sides use |
| `web/` | The page. Asks the service for everything |

`server/api.ts` lists everything the page can ask for. The page imports its type, so a mismatch fails the type check.

## Rules that mustn't break

- The service listens only on this computer, and refuses any request without this launch's key or from another address.
- Keys stay in the keychain and the service. They never go to the page, an agent, the database or a log.
- Only a person applies DNS changes, and only the exact changes they reviewed.
- Every agent's actions go through the same rules.

## Known limits

- **Vercel and Cloudflare are tested against stand-ins** built from their published APIs, not yet real accounts.
- **Claude Code's own settings also apply.** What you've allowed there runs without asking here.
- **Other agents describe their own actions.** The approval shows what they say they'll do.
- **The adaptive pointer hasn't been tried in Firefox,** and nobody has used the app with a real screen reader yet.
- **Undo lasts until the app closes,** and covers only the SPECIALISE agent's file edits.
- **An approved command can do anything your account can,** including reading the database or keychain.
- **Conversations aren't encrypted.** They're in a file only your account can read, at `~/.local/share/specialise`.
- **It isn't a desktop app yet.** It opens in your browser.

## Check your changes

```bash
npm run check
```

```bash
npm test
```
