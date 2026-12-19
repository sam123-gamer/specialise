# SPECIALISE engine

Runs a coding agent: it asks a model what to do, checks permission, runs the tool, and repeats until the work is done.

Use it through the [dashboard](../dashboard/README.md) or the [terminal app](../cli/README.md).

## How it fits together

| File | Job |
|---|---|
| `session.ts` | The loop: ask, check, run, repeat. Also sub-agents, pause, stop, guidance and retries |
| `permissions.ts` | Decides whether each action is allowed, needs asking or is blocked |
| `tools/` | Read, find, search, edit, write, run commands and keep a plan |
| `condense.ts` | Summarises a conversation that no longer fits the model's memory |
| `notes.ts` | Reads the project's `AGENTS.md` or `CLAUDE.md` |
| `checkpoints.ts` | Undo, without touching edits you made yourself |
| `workspace.ts` | Keeps file tools inside the project folder |
| `providers/` | Translate between our format and each model provider's |
| `catalog.ts` | Every provider we can connect to, its address and what's free |
| `connect.ts` | Opens a provider and lists its models |
| `credentials.ts` | Keeps keys in the macOS keychain |
| `events.ts` | Everything the engine reports, for the desktop app to show |

## Rules that mustn't break

- Every tool goes through `#authorise` in `session.ts` before it runs.
- A tool's `prepare` never changes anything.
- Conversation history is only ever added to, because rewriting it loses cached and saved reasoning. Condensing is the one exception.
- Questions reach the user one at a time, even when sub-agents run together.
- A damaged or cut-off tool call never runs.

## Known limits

- **Approved commands aren't sandboxed.** They don't receive our keys, but can still use the network and any file your account can, including saved logins.
- **Undo covers file edits, not changes made by commands.**
- **The terminal app forgets conversations when it closes.** The dashboard keeps them.
- **Condensing loses detail.** The latest request is kept word for word, the rest as a summary.
- **Sub-agents can't start their own sub-agents.**
- **macOS and Linux only.**
- Reasoning is sent back for Claude, Ollama and providers that use `reasoning_content`. Others carry on without it.
- **Keys are only saved on macOS.** Elsewhere they last until the app closes.

## Check your changes

```bash
npm run check
```

```bash
npm test
```

To see whether every provider's address still answers (this uses the internet, but sends no keys):

```bash
npm run providers
```
