# Split src/server/server.mjs into modules

Status: done, waiting for review. Written by: AGP

## Goal

`server.mjs` (1054 lines) becomes modules within section 5 of `AGENTS.md`: files under 200 lines, functions at most 50,
lines at most 140 characters, one job each. Done means:

- `server.mjs` is still what `npm start`, `npm run demo` and the desktop app run, and only wires and starts.
- Same endpoints and answers, page token, Host check, environment variables, files on disk, startup and shutdown.
- No new feature, dependency or endpoint name.

## Context

- The Host check and the page token guard the API. There is no check of `Origin` today, so there is none after this.
- `telegram`, `chats`, `routes`, `runner` and the hook call each other. They work today because all are
  names in one file, used only after everything is made.
- `src/ui/` is being split at the same time, so the block that serves the page moves unchanged into `page.mjs`.
- `telegram.mjs`, `approvals.mjs`, `chats.mjs`, `routes.mjs`, `route-wrapper.mjs` and `words.mjs` are not touched.

## Design

A module that keeps state exports one `create...` function and owns that state; nothing else changes it. What it needs
is passed in by `server.mjs`. Importing a module starts nothing: no timer, no process, no exit.

| Module | Job | State it owns |
|---|---|---|
| `environment.mjs` | Paths, ports and flags from the environment, and the check of them | none (constants) |
| `engine.mjs` | Loads engine modules, runs the engine as a child with its own environment | none |
| `pool-config.mjs` | Creates and reads the engine's config, reads its saved quota | the files |
| `demo.mjs` | Fake accounts, status and chats | the demo's current account |
| `command-policy.mjs` | Which engine commands the page may run | none |
| `live-output.mjs` | Output of a process, streamed to the page | none, works on what it is given |
| `jobs.mjs` | One-shot commands | the jobs |
| `proxy-process.mjs` | Starts and stops the proxy | the proxy process |
| `proxy-status.mjs` | Asks a running proxy over HTTP | none |
| `account-views.mjs`, `settings-view.mjs` | Accounts with their quota, and settings, as the page shows them | none |
| `run-line.mjs` | The command for the user's terminal | none |
| `app-settings.mjs` | `app-settings.json` | the settings |
| `account-order.mjs` | Order by hand and auto order, one change at a time | the queue |
| `status-watch.mjs` | Timers: quota alerts and the activity chart | none |
| `overview.mjs` | The answer of `/api/overview` | none |
| `telegram-service.mjs` | Makes the Telegram parts and joins them | the parts |
| `deliver.mjs` | A message from Telegram to its chat, in the editor or in the background | routes, runner, open chats, messages waiting |
| `agent-prompts.mjs` | Which prompts of agents go to Telegram | none |
| `telegram-hook.mjs` | Hook listener, Claude Code's settings, editor wrapper | the hook and its queue |
| `http-server.mjs` | Host check, token check, finding the route | none |
| `http-io.mjs` | Sends an answer, reads a body | none |
| `page-token.mjs` | The token of this launch | the token |
| `page.mjs`, `page-assets.mjs` | Serves the page, its logo and fonts | none |
| `shutdown.mjs` | Signals and the desktop app's messages | none |
| `api/*.mjs` | One table of routes per area: `[method, path, run]` | none |

No import cycles: imports go only towards the top of this table, and the parts of Telegram that need each other get
functions that look the other part up when called. `telegram-service.mjs` is the only place where that happens.

## Risks

- A name used before it is made: every part is made before the first timer or request can fire; the smoke test starts it all.
- A changed answer: old and new are compared on every GET, and on refusals.
- The desktop app goes away during startup: the signals are now taken once the parts exist, so a lost connection from
  before that is looked for at that moment.
- `~/.claude` and editors' settings of the owner: trials run with a `HOME` of their own.

## Test cases

1. Every GET endpoint answers as before in demo mode, the page and assets included, with their headers.
2. Refused as before: no token, wrong token, wrong Host, wrong method, unknown path. A foreign Origin is treated as before.
3. Writes that need no account: run, capture, jobs, order, auto order, awake, stop rule, rules, remote, Telegram, IDE.
4. Bad input: broken JSON, blocked command, unknown job.
5. Start and stop of the proxy, a config edit, the hook script (`scripts/smoke.mjs`).
6. Startup refusals: reserved port, equal ports, busy port, missing engine, config on port 3456.
7. Shutdown by signal, by message, and when the parent goes away, also right after the start.
8. The same files in the data folder.
9. A message from Telegram, against a fake Bot API.

## Work

1. Plan. 2. Environment, engine, config, demo, jobs, proxy, account views. 3. Settings, order, Telegram, overview.
4. HTTP and routes, `server.mjs` only wires. 5. Layout in `docs/development.md`. All by the AGP, one after the other.

## Questions and answers

None open.
