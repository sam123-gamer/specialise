# SPECIALISE in the terminal

## Run it with Node.js

With Node 24 or newer, no npm account or download folder needed:

```bash
npx https://specialise.sammit-b13.workers.dev/specialise.tgz
```

Or install it once, then run `specialise` (opens the dashboard), `specialise tui` (terminal app) or `spc`:

```bash
npm install -g https://specialise.sammit-b13.workers.dev/specialise.tgz
```

Run the same command again to update. `spc install` needs the installed version, not npx. The rest of this page is about running from the source.

A full-screen app for the coding engine. Needs Node 24 or newer, on macOS or Linux.

```bash
npm install
```

```bash
npm run engine -- --cwd /path/to/a/project
```

Press Enter to choose a provider and model. It remembers your choice.

## Free ways to run it

- **Ollama** runs models on your own computer. The app can start it, download a model that suits your memory, and give it enough room to work.
- **Kilo Gateway** has free models and needs no account. They may log what you send, so don't use them on private code.
- **Free accounts** at Groq, OpenRouter, NVIDIA, Cloudflare and others come with a daily or monthly allowance.

See them all with `npm run engine -- --list`. Free offers change often and were last checked on 19 December 2026.

## Keys

| Key | Does |
|---|---|
| Enter | Send. While it works, adds guidance |
| Alt+Enter | New line |
| Esc | Stop, or close a window |
| Ctrl+O | Change the model |
| Ctrl+P or / | Menu: the plan, sub-agents, undo, new conversation, provider keys |
| Ctrl+E | Show or shorten long output and sub-agent steps |
| ↑ ↓, Page Up, Page Down | Scroll |
| Ctrl+C | Stop, then quit |

## While it works

- **The plan.** When the model keeps a plan, it shows as a short checklist above the message box and updates in place. "Show the plan" in the menu shows all of it.
- **Sub-agents** appear under the step that started them, with their latest steps and how far they've got. Once done they fold to one line; Ctrl+E opens them again. From the menu you can stop one sub-agent, and the main agent carries on, or send one of them guidance.
- **Questions from a sub-agent** say which sub-agent is asking.
- **Reasoning** shows as one dimmed line at the bottom while the model thinks.
- **Tokens.** The bottom row counts tokens while it works, and each task ends with its time and the tokens it used, sub-agents included. Nothing is shown for providers that don't report them.

## spc and shared memory

Run npm run install:cli at the repository root. Add ~/.local/bin to PATH if needed and keep the source folder in place. Run spc by itself to open the agent. The slash menu can save project notes or insert a note into a draft for review.

- spc git status runs a non-interactive command, compressing repeated lines and keeping up to 4,000 characters at either end of stdout. Use spc --raw for interactive programs or exact output.
- spc remember "Use npm test" saves a note for this exact directory. Add --device before the text for all projects. spc recall npm searches. spc forget 12 removes note 12.
- spc ask codex "Check npm scripts" also works with claude or gemini. Requires the corresponding CLI and account. Those agents can use their own tools and billing.
- Shared memory → Agent access controls automatic matching. Up to three matching excerpts from the latest 100 notes go to a selected agent and potentially its provider. Removing a note does not erase earlier chats. The local SQLite file is under $XDG_DATA_HOME/specialise/memory or ~/.local/share/specialise/memory. Programs running as you can read it. Never store secrets.

## Colours

Dark charcoal with eucalyptus, warm ivory and coral is the default. Set SPECIALISE_THEME=light or use --theme light with the original CLI. True colour, 256 colour and NO_COLOR are supported.

## How it fits together

| File | Job |
|---|---|
| `app.ts` | Connects keys, engine and screen |
| `view.ts` | Turns the app's state into lines. Changes nothing |
| `text.ts` | Measures, wraps and colours text |
| `screen.ts` | Takes over the terminal and always gives it back |
| `editor.ts` | Typing and the cursor |

Two rules matter most. All text from models, files and commands goes through `clean` before it's shown, including sub-agent titles, plans and reasoning. And nothing typed or pasted before a question appeared can answer it: keys pressed in a window, such as the menu, don't count either, so a question behind a window waits a moment after the window closes.
