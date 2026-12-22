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
| `site/` | Landing page, a separate repository ([Rokotix/agent-pool-site](https://github.com/Rokotix/agent-pool-site)); git-ignored here |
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
npm run dist:win      # dist/: NSIS installer (.exe) for x64 (Windows on ARM runs it too)
npm run dist:linux    # dist/: AppImage and .deb for x64. Build on Linux (node-pty is compiled there)
```

The **Release** GitHub workflow (`.github/workflows/release.yml`) builds all three on their own runners
and publishes them; see below.

The builds are not code-signed:

- **macOS** signs ad hoc only, without a Developer ID or notarization. A `.dmg` downloaded in a browser is
  marked as coming from the internet, and Gatekeeper blocks the app's first launch ("Apple could not
  verify…"): click Done, then System Settings → Privacy & Security → **Open Anyway**. The dmg window
  shows these steps. It is needed once: updates are downloaded by the app itself and open without it.
  To skip it entirely, install from Terminal instead; a copy fetched with `curl` carries no such mark:

  ```bash
  curl -fsSL https://github.com/Rokotix/agent-pool/releases/latest/download/install.sh | sh
  ```

  The script (`scripts/install.sh`, attached to every release) picks the Apple silicon or Intel build,
  checks its sha512, puts Agent Pool in `/Applications` (or `~/Applications`) and opens it. Run it again
  to update by hand.
- **Windows** SmartScreen shows "Windows protected your PC": More info → Run anyway.

## Releasing and updates

Releases are automatic. Raise `version` in `package.json` and push to `main`:

```bash
npm version patch --no-git-tag-version   # or minor / major, or edit package.json
git commit -am "Release 0.1.1" && git push
```

The **Release** workflow then builds macOS, Windows and Linux on GitHub's runners and publishes GitHub
release `v0.1.1` with every file attached. It uploads to a draft and publishes only when all files
are there. A push that does not change the version to a new one builds nothing.

From there, nothing else needs doing:

- **The app** checks `https://github.com/Rokotix/agent-pool/releases/latest/download/latest*.yml` at
  launch and every 6 hours. When there is a newer version an **Update to vX.Y.Z** button appears in the
  header (Help shows the version and a **Check for updates** button; the app menu has **Check for
  Updates…**).
  - **Windows and Linux (AppImage, .deb)**: Update downloads the new build, quits, installs and
    restarts.
  - **macOS**: Update downloads the new `.zip`, checks its sha512, quits, swaps the app bundle in place
    and opens it again (Squirrel.Mac, electron-updater's way, needs a signed app). If the app is not
    running from a folder it can write to (straight from the dmg or from Downloads), it falls back to
    the old way: it downloads the new `.dmg` to Downloads,
    checks its sha512, opens it and quits; drag Agent Pool onto Applications and choose Replace.
- **The site** (`site/`) reads the latest release from the GitHub API when the page opens, so its
  Download section always offers the newest files without a redeploy.

Run the workflow by hand (Actions → Release → Run workflow) for a test build of chosen targets, whose
files come back as run artifacts, or tick **Publish a release** to release the current version.

To serve updates from your own server instead, set the repository variable `AP_UPDATE_URL` (or the
environment variable for a local build) to that folder and upload the release files there, the
`latest*.yml` files last. Apps built before the change keep checking the old place.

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
