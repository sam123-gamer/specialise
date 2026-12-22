# SPECIALISE specialists

Nineteen agents that build SPECIALISE and can later ship inside it as its starting workforce.

| Agent | Person | Speciality |
|---|---|---|
| `orchestrator` | Mara Voss | Plans, assigns and checks the work |
| `product-planner` | Idris Calloway | Specifications and acceptance criteria |
| `technical-researcher` | Noor Halabi | Verifies outside facts from primary sources |
| `runtime-engineer` | Tomas Reyle | Our coding engine |
| `provider-engineer` | Yuki Arden | Model providers |
| `protocol-engineer` | Femi Castellan | Outside agents and connectors |
| `desktop-engineer` | Astrid Boone | Desktop app, local service and keychain |
| `interface-engineer` | Leila Okafor | Screens, approvals and accessibility |
| `data-engineer` | Casimir Dunn | History, memory and spend |
| `release-engineer` | Rhea Thorne | Vercel, Cloudflare and DNS |
| `security-reviewer` | Viktor Salas | Finds routes to power the user didn't give |
| `test-engineer` | Wren Adeyemi | Tests and the coding benchmark |
| `code-reviewer` | Dmitri Lowe | Finds real defects in changes |
| `account-builder` | Ines Varga | Accounts, sign-in codes and sessions |
| `onboarding-builder` | Theo Lindqvist | First run and automatic setup |
| `machine-builder` | Priya Nandakumar | This computer, live readings and agent stats |
| `signin-builder` | Mateo Brandt | Signing in to agents and models without keys |
| `hosting-builder` | Kenji Moreau | Hosting, deploys, DNS and registrars |
| `polish-builder` | Sofia Kerr | Fixes and consistency across screens |

## Files

- `specialists/`: one file per agent, in Claude Code's subagent format
- `shared/`: rules every agent follows. Edit them here, never inside an agent
- `handoff.ts`: the task and report format, and the check that rejects unsupported "done" claims
- `check.ts`: checks every agent against the framework

After editing anything here, run:

```bash
node agents/check.ts --sync
```

## Limits

- The tool list in each file is enforced by Claude Code. The "Alone, Ask first, Never" rules are instructions, so SPECIALISE's own Rules feature must enforce them in the product.
- `code-reviewer` can use the terminal, so its no-editing rule is an instruction too. `security-reviewer` has no tool that can edit.
- The orchestrator's list of allowed specialists is enforced only when it runs as the main agent: `claude --agent orchestrator`.
