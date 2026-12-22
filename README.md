# Agent Pool

<img src="assets/logo.svg" width="48" alt="">

Agent Pool runs several Claude and Codex accounts behind one local proxy. When an account runs low on
quota, new requests move to the next one, so Claude Code and Codex keep working. Everything is managed
from a web UI: accounts, rotation and quota settings, model routes, a built-in terminal and one-click
IDE setup.

The proxy itself is [teamclaude](https://github.com/KarpelesLab/teamclaude) (MIT), vendored in `engine/`.

## Run from source

Requires Node 20 or newer.

```bash
npm install          # once: terminal (node-pty, ws, xterm.js) and desktop tooling
npm start            # http://127.0.0.1:4747/
npm run demo         # 20 fake accounts and simulated quota, no proxy needed (data in data-demo/)
```

Ports: `UI_PORT=4800 TC_PORT=3470 npm start`. `TC_PORT` is only read on the first run, when the config
file is created.

## Layout

| Path | What it is |
|---|---|
| `src/server/` | Local HTTP server: API, jobs, proxy control (`server.mjs`), IDE setup (`ide.mjs`), terminal (`terminal.mjs`), global rules (`rules.mjs`) |
| `src/ui/` | The single-page UI (`index.html`) |
| `src/desktop/` | Desktop app shell (Electron): window and server child (`main.cjs`), updates (`updates.cjs`), page bridge (`preload.cjs`) |
| `build/` | App icon (`icon.png`, rendered from `assets/logo.svg`) |
| `electron-builder.config.cjs` | Desktop build settings |
| `engine/` | Vendored teamclaude runtime: `src/`, `claude-code/` plugin, `LICENSE`. See `engine/UPSTREAM.md` |
| `assets/` | Logo |
| `data/` | Config, state and backups. Holds account tokens: git-ignored |

## Desktop app

The desktop app is the same UI in its own window. It starts the server itself, on its own Electron
binary in Node mode, so it needs no Node install. Its data lives in the app's data folder rather than
`data/`:

| OS | Data folder |
|---|---|
| macOS | `~/Library/Application Support/Agent Pool/data` |
| Windows | `%APPDATA%\Agent Pool\data` |
| Linux | `~/.config/Agent Pool/data` |

Help → Server Log and Help → Data Folder open them. Quitting the app stops the server and any proxy
started from it.

```bash
npm run desktop       # run the desktop shell from source
npm run dist:mac      # dist/: .dmg and .zip for Apple silicon and Intel
npm run dist:win      # dist/: NSIS installer (.exe) for x64 and arm64
npm run dist:linux    # dist/: AppImage and .deb for x64. Build on Linux (node-pty is compiled there)
```

The **Desktop build** GitHub workflow (`.github/workflows/release.yml`) builds all three on their own
runners. Run it from the Actions tab or push a `v*` tag; the files come back as run artifacts.

The builds are not code-signed:

- **macOS** signs ad hoc only. The first launch of a downloaded copy is blocked by Gatekeeper: right-click
  the app → Open, or System Settings → Privacy & Security → Open Anyway.
- **Windows** SmartScreen shows "Windows protected your PC": More info → Run anyway.

## Releasing and updates

The app checks for a new version at launch and every 6 hours, from a folder on your own server. When
one is found, an **Update to vX.Y.Z** button appears in the header (Help shows the version and a
**Check for updates** button; the app menu has **Check for Updates…**).

- **Windows and Linux (AppImage, .deb)**: Update downloads the new build, quits, installs and restarts.
- **macOS**: an unsigned app cannot replace itself, so Update downloads the new `.dmg` to Downloads,
  checks its sha512, opens it and quits; drag Agent Pool onto Applications and choose Replace.

To release:

1. Raise `version` in `package.json` (updates are found by version number), commit, tag `vX.Y.Z`.
2. Build with the update folder set, either in the workflow (repository variable `AP_UPDATE_URL`) or
   locally: `AP_UPDATE_URL=https://example.com/agent-pool/ npm run dist:mac`.
   A build made without `AP_UPDATE_URL` never checks for updates.
3. Upload everything from `dist/` (or the workflow artifacts) to that folder: the installers, the
   `.zip` files, the `.blockmap` files and `latest-mac.yml`, `latest.yml` (Windows) and
   `latest-linux.yml`. Upload the installers first and the `latest*.yml` files last, so nobody is told
   about a version whose files are not there yet.

The folder must be served over HTTPS (plain HTTP works only for testing on 127.0.0.1). Changing the URL
later needs one more build with the new value, installed the old way.

## Isolation from a standalone teamclaude

Agent Pool can run next to a separately installed teamclaude without touching it.

| | Standalone teamclaude | Agent Pool |
|---|---|---|
| Config | `~/.config/teamclaude.json` | `data/agent-pool.json` |
| Proxy port | 3456 | 3466 (3456 is refused) |
| Code | global install | `engine/` |
| Self-update | on | off |

Commands that would write outside this folder are refused in the UI: `run`, `attach`, `update`,
`callback`, `service install/uninstall`, `alias --install` and `codex-config --install`.

## Terminal

The **Terminal** tab is a real login shell (`$SHELL -l`, home directory) over a PTY and a WebSocket.
It listens on 127.0.0.1 only and needs the per-launch UI token; Host and Origin are checked. The
**Claude** and **Codex** buttons start those CLIs through Agent Pool, and offer to install a CLI that is
missing. The shell survives a page reload and closes with the server.

## IDE setup

The `</>` button finds VS Code, Cursor, Windsurf, VSCodium and other VS Code based IDEs. **Connect**
installs the Claude Code extension when it is missing and sets `claudeCode.environmentVariables` to
`ANTHROPIC_BASE_URL=http://localhost:3466` in the IDE's `settings.json`, edited in place so comments
survive. The previous proxy variables are saved in `data/ide-state.json` and a copy of the file in
`data/ide-backups/`; **Disconnect** restores them. Reload the IDE window afterwards.

## Global rules

Settings → Global rules holds instructions that every agent session on this machine follows.
Agent Pool writes them into a marked block in each agent's global instruction file:

| Agent | File |
| --- | --- |
| Claude Code (CLI and IDE extension) | `~/.claude/CLAUDE.md` (or `$CLAUDE_CONFIG_DIR/CLAUDE.md`) |
| Codex | `~/.codex/AGENTS.md` (or `$CODEX_HOME/AGENTS.md`) |

Text outside the block is never changed. Before each change the file is copied to
`data/rules-backups/`. Unchecking an agent, or applying empty rules, removes the block.
New sessions pick the rules up; running sessions keep what they loaded.

## Notes

- **Import from Claude Code** shares that login's refresh token with any other tool that holds it, and
  the two can invalidate each other. Prefer adding accounts with **Claude** (browser sign-in).
- Stopping the server also stops a proxy it started.
- The server binds to 127.0.0.1, checks the Host header and requires a token generated at each launch.
