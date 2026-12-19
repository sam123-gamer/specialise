# SPECIALISE in the terminal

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
| Ctrl+P or / | Menu: undo, new conversation, provider keys |
| Ctrl+E | Show or shorten long output |
| ↑ ↓, Page Up, Page Down | Scroll |
| Ctrl+C | Stop, then quit |

## How it fits together

| File | Job |
|---|---|
| `app.ts` | Connects keys, engine and screen |
| `view.ts` | Turns the app's state into lines. Changes nothing |
| `text.ts` | Measures, wraps and colours text |
| `screen.ts` | Takes over the terminal and always gives it back |
| `editor.ts` | Typing and the cursor |

Two rules matter most. All text from models, files and commands goes through `clean` before it's shown. And nothing typed or pasted before a question appeared can answer it.
