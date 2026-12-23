# Vet cleanup: the server modules, the desktop shell and the smoke test
Status: done, waiting for review. Written by: AGP

## Goal: what is needed, and what "done" means

`node vet/check.mjs` reports nothing, neither error nor warning, on these files and on the new ones split from them,
and they do exactly what they did:
`src/server/` ide, remote, open-chats, awake, activity, rules, runner, tap, auto-order, config-edit, quota-alerts;
`src/desktop/` main, updates; `scripts/smoke.mjs`.

- `ide.mjs`, `remote.mjs` and the others export the same names, with the same arguments and results.
- Old and new code give the same files and answers for the same inputs.

## Context: what was found in the code

- `ide.mjs` (364 lines) holds three jobs: finding editors, editing JSON with comments, connecting and restoring.
- `remote.mjs` (458 lines) holds five: running cloudflared, the tunnel, the gateway, the devices, the view for the page.
- `updates.cjs` (194 lines) holds the check for updates and the way macOS installs one.
- `main.cjs` would pass 175 lines once its packed lines are opened.
- `auto-order.mjs` and `config-edit.mjs` are clean already and stay as they are.
- `server.mjs` finds `config-edit.mjs` through `remote.mjs`, so it stays in `src/server/`.

## Design

| Public entry | New module | Job |
| --- | --- | --- |
| `ide.mjs` | `jsonc.mjs` | Read and change one member of JSON with comments |
| | `editors.mjs` | Which editors there are, where they keep things, their extension |
| | `editor-settings.mjs` | Read, describe, back up and write an editor's settings file |
| `remote.mjs` | `remote-state.mjs` | Paths, log, live status and what is saved |
| | `cloudflared.mjs` | Find, install and run the cloudflared program |
| | `remote-tunnel.mjs` | Sign in, create, run, stop and remove the tunnel |
| | `remote-gateway.mjs` | What a request from the internet has to pass |
| | `remote-devices.mjs` | Devices and their keys, config edits |
| | `port-open.mjs` | Whether something listens on a port of this computer |
| `updates.cjs` | `mac-update.cjs` | Download and install an update on macOS |
| `main.cjs` | `ui-port.cjs`, `menu.cjs` | Choice of the page's port; the app menu |

Imports go one way: public entry, then the modules above, then `remote-state.mjs`, `port-open.mjs` and `jsonc.mjs`.

## Risks: data, permissions, load, and how each is prevented

- A user's editor settings damaged: the code moves unchanged, with parse check, backup and write in the same order.
- The pool open to somebody without a key: the gateway's checks move as one block. Key, path, port, in that order.
- A setting lost at a reload: `remote.json` and `ide-state.json` keep their format.
- Desktop parts cannot be seen without a window: they run against a stand-in for Electron, old beside new.

## Test cases

1. Settings: empty, missing, comments, trailing commas, tabs, CRLF, one line, a user's own variables and proxy, damaged.
2. Connect, connect again, disconnect, wrapper set, removed, and one of the user's own: same file, backup, state, result.
3. Gateway: right, wrong and missing key, a removed device, control routes in several spellings, proxy off, upgrade.
4. Gateway: Cloudflare's and forwarding headers are dropped and replaced.
5. Tunnel with a made-up `cloudflared`: sign-in, setup, run, stop, remove, sign-out, exit and errors; same log and files.
6. Desktop with a made-up Electron: start, menu, port choice, shutdown; update download, damaged download.
7. `node scripts/smoke.mjs` passes.

## Work

| Number | Task | Level | Files |
| --- | --- | --- | --- |
| 1 | Split `ide.mjs` | AGP | `ide`, `jsonc`, `editors`, `editor-settings` |
| 2 | Split `remote.mjs` | AGP | `remote`, `remote-*`, `cloudflared`, `port-open` |
| 3 | Open packed lines, one commit per file | AGP | the other server modules, `smoke.mjs` |
| 4 | Split the desktop files | AGP | `src/desktop/` |
| 5 | Real faults, one commit each | AGP | where found |

## Questions and answers

None. Open for the owner: the same check in the engine itself, see the last commits.
