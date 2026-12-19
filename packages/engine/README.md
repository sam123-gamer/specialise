# SPECIALISE engine

Runs a coding agent: it asks a model what to do, checks permission, runs the tool, and repeats until the work is done.

## Try it

Needs Node 24 or newer and a model provider.

```bash
npm install
```

```bash
npm run engine -- --cwd /path/to/a/project
```

That uses Claude, with the key in `ANTHROPIC_API_KEY`. For any OpenAI-compatible provider, add `--base-url` and `--model`, and put the key in `SPECIALISE_API_KEY` if it needs one. Model providers charge for use.

## How it fits together

| File | Job |
|---|---|
| `session.ts` | The loop: ask, check, run, repeat. Also pause, stop, guidance and retries |
| `permissions.ts` | Decides whether each action is allowed, needs asking or is blocked |
| `tools/` | Read, find, search, edit, write and run commands |
| `checkpoints.ts` | Undo, without touching edits you made yourself |
| `workspace.ts` | Keeps file tools inside the project folder |
| `providers/` | Translate between our format and each model provider's |
| `events.ts` | Everything the engine reports, for the desktop app to show |

## Rules that mustn't break

- Every tool goes through `#authorise` in `session.ts` before it runs.
- A tool's `prepare` never changes anything.
- Conversation history is only ever added to. Rewriting it loses cached and saved reasoning.
- A damaged or cut-off tool call never runs.

## Known limits

- **Approved commands aren't sandboxed.** They don't receive our keys, but can still use the network and any file your account can, including saved logins.
- **Undo covers file edits, not changes made by commands.**
- **Conversations are lost when the app closes.**
- **Very long tasks stop** when the model's memory fills up.
- **macOS and Linux only.**
- Some providers need their reasoning sent back in their own format. Only Claude's is supported so far.

## Check your changes

```bash
npm run check
```

```bash
npm test
```
