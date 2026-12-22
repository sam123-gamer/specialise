# SPECIALISE

A control centre for your coding agents, on your own computer. Start a task, watch agents work live,
approve each change or command before it happens, deploy the result, and keep an eye on it all from
your phone.

- **Works with the agents you have:** Claude Code, Codex, OpenCode and SPECIALISE's own agent, with
  models from many providers, or local ones through Ollama.
- **You stay in charge:** agents read freely and ask before they edit a file or run a command.
- **Deploys and domains:** Vercel, Cloudflare and more, including DNS records.
- **Everything stays on your computer:** the dashboard runs locally, and your account lives here too.

## Start

Needs [Node.js](https://nodejs.org) 24 or newer.

```bash
npx specialise
```

That starts the dashboard and opens it in your browser. To keep it installed:

```bash
npm i -g specialise
```

Then run:

| Command | What it does |
|---|---|
| `specialise` | Starts the dashboard and opens it |
| `specialise --no-open` | Starts it and prints the private link instead |
| `specialise tui` | The full-screen terminal app |
| `spc --help` | Quick commands for your computer, agents and notes |

Run `npm i -g specialise` again to update.

## Your phone

The SPECIALISE iPhone app shows live stats and lets you answer agents from anywhere in the house.
Pair it from **Account → Your phone** in the dashboard by scanning the QR code with your iPhone's Camera.

## More

- Website: https://specialise.sammit-b13.workers.dev
- Source and issues: https://github.com/sam123-gamer/specialise
