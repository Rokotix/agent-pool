# Development

How Agent Pool is built, released and wired to the tools it serves. For what it does and how to install
it, see the [README](../README.md).

## Run from source

Requires Node 22.15 or newer.

```bash
npm install          # once: fonts and desktop tooling
npm start            # http://127.0.0.1:4747/
npm run demo         # 20 fake accounts and simulated quota, no proxy needed (data in data-demo/)
```

Ports: `UI_PORT=4800 TC_PORT=3470 npm start`. `TC_PORT` is only read on the first run, when the config
file is created.

## Docker

A copy to develop with, next to the installed app: its page is on port 4800 and its proxy on 3470, and it keeps its
data in a volume of its own. Nothing is shared with the app on the computer.

```bash
docker compose up -d --build            # http://localhost:4800
docker compose restart app              # after a change in src/ or engine/
docker compose run --rm --build test    # the whole test suite on Linux
docker compose down                     # keeps the data; down -v deletes it, with the accounts in it
```

`src/` and `engine/` are mounted read-only, so a change there only needs the restart. `package.json` or any other
file is part of the image and needs `up -d --build`. The `test` service runs the suite on Linux, which is the way to
run it on a Windows computer.

The proxy is off after `up` and after every restart: start it on the page, once there is an account. Each worktree uses
the same container, image and data, so `up` in another one replaces what runs.

The page and the proxy listen on 127.0.0.1 inside the container, which Docker cannot publish, so `socat` passes on
what arrives at the container's address. The published ports stay on 127.0.0.1 because the proxy trusts whoever
reaches it, and both numbers of a port have to be the same.

The container does not see the programs of the computer, so setup of IDEs and of the Claude app, keep awake, and
Telegram into chats do not work in it. The browser cannot reach a sign-in callback in the container either:

- **Claude** (also the 1-year token): open the link the page shows, sign in, and paste the code into the page.
- **Codex**: the page has no way to finish it. Run it in a terminal, and after signing in copy the address of the page
  that does not load and paste it there, within 2 minutes:

  ```bash
  docker compose exec -e TEAMCLAUDE_CONFIG=/data/agent-pool.json app node engine/src/index.js login --codex
  ```

## Layout

| Path | What it is |
|---|---|
| `src/server/` | Local HTTP server, started by `server.mjs`; see below |
| `src/ui/` | The single-page UI: `index.html`, its parts in `html/`, styles in `css/` (colors, text sizes and corners in `theme.css` only, dark and light, as in ops), scripts in `js/`. The server lists these files at start, so restart it after adding one or pulling |
| `src/desktop/` | Desktop app shell (Electron): window and server child (`main.cjs`), its theme (`window-theme.cjs`), app menu (`menu.cjs`), port of the page (`ui-port.cjs`), updates (`updates.cjs`, on macOS `mac-update.cjs` and `download.cjs`), page bridge (`preload.cjs`) |
| `build/` | App icon (`icon.png`, rendered from `assets/icon.svg`) |
| `electron-builder.config.cjs` | Desktop build settings |
| `engine/` | Vendored teamclaude runtime: `src/`, `claude-code/` plugin, `LICENSE`. See `engine/UPSTREAM.md` |
| `assets/` | Logo |
| `docs/` | This page and the README screenshot |
| `data/` | Config, state and backups. Holds account tokens: git-ignored |

### The server

`server.mjs` makes the parts, joins them and starts them; it holds no logic. A module that keeps state exports one
`create...` function, owns that state and gets what it needs passed in. Importing a module starts nothing.

| In `src/server/` | What it is |
|---|---|
| `environment.mjs`, `engine.mjs`, `pool-config.mjs` | Paths and ports from the environment, running the engine, its config file |
| `http-server.mjs`, `http-io.mjs`, `page-token.mjs` | Host and token checks, finding the route, reading and answering |
| `ui-files.mjs` | The page put together from its parts, its styles, scripts, logo and fonts, from an exact list of files |
| `api/` | The endpoints, one file per area. Each gives a table of `[method, path, run]` |
| `overview.mjs`, `account-views.mjs`, `settings-view.mjs`, `run-line.mjs` | What the page shows |
| `command-policy.mjs`, `jobs.mjs`, `live-output.mjs` | Engine commands from the page, and their output |
| `proxy-process.mjs`, `proxy-status.mjs`, `status-watch.mjs`, `activity.mjs`, `awake.mjs` | The proxy: start and stop, what it says, looking at it on a timer, requests per minute, keep awake |
| `app-settings.mjs`, `account-order.mjs`, `auto-order.mjs` | The app's own settings, the order of the accounts |
| `pool-actions.mjs` | What the window and Telegram can both change in the pool, with one set of checks |
| `telegram.mjs`, `telegram-linking.mjs`, `telegram-link.mjs`, `telegram-polling.mjs` | The bot: its parts put together, linking it, its settings file and calls, asking for updates |
| `telegram-messages.mjs`, `telegram-commands.mjs`, `telegram-buttons.mjs`, `telegram-tap.mjs`, `telegram-held.mjs`, `telegram-stop.mjs` | What the user writes and taps there, messages that wait for a choice, stopping an agent |
| `telegram-outbox.mjs`, `telegram-text.mjs`, `telegram-files.mjs`, `telegram-turns.mjs`, `telegram-follow.mjs` | What it sends: in order, as Telegram takes it, of which chats |
| `telegram-chats.mjs`, `telegram-name.mjs`, `telegram-models.mjs`, `telegram-modes.mjs` | The chats in it: list, opening, the bot's name, model, effort and mode |
| `telegram-topics.mjs`, `telegram-menu.mjs`, `telegram-live.mjs`, `telegram-pinned.mjs`, `telegram-asking.mjs` | A topic for each chat, its buttons and commands, an answer while it is written, the pinned quota, the questions of agents |
| `telegram-blocks.mjs`, `telegram-fit.mjs`, `telegram-rich.mjs`, `telegram-quota-look.mjs` | The Markdown of agents and the quota as Telegram's rich messages |
| `telegram-pool*.mjs` | Its commands for the pool |
| `telegram-service.mjs` | Makes the parts of [Telegram](#telegram) and joins them |
| `approvals.mjs`, `prompt-view.mjs`, `claude-hooks.mjs`, `hook-server.mjs` | The questions of Claude Code, how they read, our hooks in its settings, where they arrive |
| `deliver.mjs`, `agent-prompts.mjs`, `telegram-hook.mjs`, `telegram-quota.mjs` | Messages to chats, which prompts go to Telegram, the hook and Claude Code's settings, quota on request |
| `telegram-waiting.mjs`, `telegram-entering.mjs`, `telegram-unsent.mjs`, `telegram-sent.mjs`, `telegram-tabs.mjs`, `open-elsewhere.mjs`, `open-chats.mjs`, `open-sessions.mjs` | Messages on their way: waiting, going into an editor, not sent, waiting for the answer, and chats open where Telegram cannot write, or only once they are opened again |
| `reopen-chat.mjs`, `chat-process.mjs`, `chat-titles.mjs`, `editor-helper.mjs`, `vsix.mjs`, `../editor-helper/` | Opening an old chat again in its editor: asking for it, whether the chat is at rest, what its tab is called, installing the extension that does it, its package, the extension |
| `remote.mjs`, `remote-*.mjs`, `cloudflared.mjs`, `cloudflared-command.mjs`, `gateway-headers.mjs`, `tap.mjs` | Remote access, chats of other devices |
| `ide.mjs`, `editors.mjs`, `editor-*.mjs`, `window-switch.mjs`, `window-rest.mjs`, `jsonc.mjs`, `claude-app.mjs`, `claude-app-features.mjs`, `rules.mjs` | Setup of the IDEs and of the Claude app, global rules |
| `demo.mjs`, `shutdown.mjs` | Fake data of the demo; starting step by step and ending, after which nothing is started |

## Tests

```bash
npm test                          # test/: the Telegram side, about a minute
node scripts/smoke.mjs            # the app starts; --packaged after a build
```

The tests start the app from the source tree in throwaway folders, with a home of their own and free ports, so
they can run next to a running Agent Pool. Telegram and the Messages API are fakes in `test/support/`.

The `test/agent-*.test.mjs` files drive the real Claude Code program against the fake API. It is taken from
`PATH`, or from `CL=/path/to/claude`. Those that open a terminal need `python3` as well. Without them, and on
Windows, these tests are skipped and say why.

GitHub Actions runs `npm test` for every pull request and every push to `main` (`.github/workflows/test.yml`),
on Linux and macOS and without Claude Code; the **Release** workflow builds nothing unless it passes.

`npm test` passes on Linux and macOS. On Windows it does not, and this is known and measured: on main, 98 tests
failed and 79 passed. The cause is the test harness, not the app. One confirmed root cause is
`test/support/remote-world.mjs`, which writes its stand-in for cloudflared as a file named `cloudflared` with a
`#!<node>` first line and mode 755. Windows cannot run that, so every remote test waits out its 15-second timeout.
A second confirmed root cause is `test/support/api-world.mjs`, which links the engine into a throwaway folder with
`symlinkSync`: on Windows that needs Developer Mode or admin rights, so it fails with `EPERM` and takes the eleven
test files that use `apiWorld()` with it. **This one is a setting of the machine, not a fault in the code**: turn
Windows Developer Mode on (Settings, System, For developers) and those eleven files stop failing for this reason.
Switching it needs an elevated process. It is said to be held under
`HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock`, which was where an unset value was found on the
machine this was measured on; that detail is not what matters, the setting is. Developer Mode does nothing for
the `cloudflared` cause above, which has to be fixed in the fixture. Other files fail for their own reasons, as
early as `test/api-bad-address.test.mjs`. A whole run there does not even end: after the last file the runner
hangs instead of printing its totals, and has to be stopped by hand, so the figures above were counted from what
it had printed by then.

What does run on Windows is `node scripts/try-windows-editor.mjs`: it drives the launcher, a stand-in extension,
a stand-in Claude Code and a stand-in Telegram through the whole way in a throwaway folder. It needs
`npm run build:windows` first, and GitHub Actions runs both on every pull request and before every release.
Beside the trial, the `windows` job of `test.yml` runs the test files that do pass there, named one by one:
`windows-launcher`, `editor-pipe`, `editor-pipe-windows`, `editor-program-windows`, `telegram-delivery`,
`telegram-take-back` and `telegram-next-turn`. The first four cover only what is different on Windows and skip
themselves everywhere else, so that job is the only place they run at all.

`npm run build:windows` compiles `src/windows/claude-in-editor.cs` and `win32-calls.cs` with the C# compiler that
is part of Windows, and copies the Node it runs on, into `build/windows/` (git-ignored). When working from source
on Windows, run it once by hand; `npm run dist:win` runs it itself.

Thirteen of the cases in `test/telegram-delivery.test.mjs`, `telegram-take-back.test.mjs` and
`telegram-next-turn.test.mjs` run on Windows. Six do not, and each says its own reason in the test output rather
than only "Windows", so that whoever lifts them knows what to build:

- Five need **a Windows stand-in for Claude Code**. A run in the background starts Claude Code itself, and
  `findClaude()` (`src/server/runner.mjs`) looks for `claude.exe`, while `test/support/telegram-app.mjs` copies
  `fake-claude.mjs` to `bin/claude`, which Windows will not run under that name. The shipping code is right: the
  real `claude.exe` that the IDE extension brings sits exactly where `findClaude()` looks for it
  (`~/.vscode/extensions/anthropic.claude-code-<version>/resources/native-binary/claude.exe`), and was found
  there on a real Windows machine. Only the fixture is wrong, so do not "fix" `findClaude()` for this.
- One needs to hold a program still, which is `SIGSTOP` and `SIGCONT`: Node has neither on Windows.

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
npm run dist:linux    # dist/: AppImage and .deb for x64. Build on Linux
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

Each build is started once before anything is published (`scripts/smoke.mjs --packaged`: the server, the
proxy, a config edit and the hook script, in the packaged runtime). Without the flag it checks the source tree.

From there, nothing else needs doing:

- **The app** checks `https://github.com/Rokotix/agent-pool/releases/latest/download/latest*.yml` at
  launch and every 6 hours. When there is a newer version an **Update to vX.Y.Z** button appears in the
  header (the app menu has **Check for Updates…**).
  - **Windows and Linux (AppImage, .deb)**: Update downloads the new build, quits, installs and
    restarts. If the installer does not start on Linux, the server is started again and the button says why; the
    proxy has to be started by hand. On Windows the updater reports that only when the app is already quitting.
  - **macOS**: Update downloads the new `.zip`, checks its sha512, quits, swaps the app bundle in place
    and opens it again (Squirrel.Mac, electron-updater's way, needs a signed app). If the app is not
    running from a folder it can write to (straight from the dmg or from Downloads), it falls back to
    the old way: it downloads the new `.dmg` to Downloads,
    checks its sha512, opens it and quits; drag Agent Pool onto Applications and choose Replace.

Run the workflow by hand (Actions → Release → Run workflow) for a test build of chosen targets, whose
files come back as run artifacts, kept for one day, or tick **Publish a release** to release the current version.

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

## IDE setup

Settings → Connect lists the IDEs built on VS Code that are on this computer. `src/server/editor-scan.mjs` finds them by their
`product.json` (its program, settings and extensions folders), in the usual install folders, on the PATH, and on a Mac wherever
Spotlight knows an app, so one without a name in `editors.mjs` is found too. `AP_EDITOR_ROOTS` replaces those places: every test
sets it, so that none finds a real editor. JetBrains IDEs run the `claude` of a terminal and have no such setting. **Connect**
installs the Claude Code extension when it is missing and sets `claudeCode.environmentVariables` to
`ANTHROPIC_BASE_URL=http://localhost:3466` in the IDE's `settings.json`, edited in place so comments
survive. The previous proxy variables are saved in `data/ide-state.json` and a copy of the file in
`data/ide-backups/`; **Disconnect** restores them.

It takes one press. The extension reads its variables for every chat it starts, so new chats are right at once. In VS Code and
VSCodium a window with a chat from before, or that shows only the sign-in, loads itself again (`window-switch.mjs`): our small
extension (`src/editor-helper/switch.js`) is put into the editor for as long as that takes, and a window goes once its chats
rest and nobody touched it for a while, for an hour at most. Text typed and not sent is lost then, and so is the work of an
agent of another extension (Copilot, Cline): nothing tells whether one is at work. The app asks in
`data/switch/<IDE>/ask.json`, a window answers beside it under its process id. Just before it goes it looks at Claude's own list
of chats once more, so that one that began meanwhile holds it back. Windows of another computer (SSH, containers) read the
settings there and are left alone. The row says to reload the window once where it cannot be done: other editors, whose own
agents would end with the window, Windows, and a window that still runs an older version of our extension. Only the IDE's
default profile is connected, not one with settings of its own.

The extension asks for a login on a computer that is signed out of Claude, though the proxy needs none. Connect asks the
extension's own Claude Code (`auth status`, from 2.1.41), and when it is signed out adds `ANTHROPIC_AUTH_TOKEN=agent-pool`, a
placeholder the proxy replaces by an account's token (`src/server/editor-sign-in.mjs`). It would hide a real sign-in and its
claude.ai features, so it is never added over one. The Connect page offers to add or remove it when that changes.

## Claude app

Settings → Connect → Desktop app sets up the Claude app's own mode for gateways (`src/server/claude-app.mjs`): an applied entry in
`configLibrary/`, Developer Mode, and the mode the app opens in, all in its `Claude-3p` folder. It then opens without a sign-in, after
the user quits and reopens it. The folder of its claude.ai mode is not touched. **Disconnect** puts back what was there, from
`data/claude-app-state.json`. The folder and the library are documented by Anthropic; `deploymentMode` in
`claude_desktop_config.json` and `developer_settings.json` were read in version 19.56994, so check them when it stops working.

That mode leaves some features off until the configuration turns them on: import and export, web access in the Claude tab, the built-in
browser, Design and Slides, Auto mode outside Code, projects that Claude coordinates, the iOS Simulator, desktop extensions. `claude-app-features.mjs` lists them.
What the user sets in the app's own window stays until **Disconnect**: each feature is offered once, and `data/claude-app-state.json`
notes which were. One added later shows **Update** on the page.
Web access needs version 19.28495 of the app or later.
Web search, the 1M context and the checks of Auto mode need no setting, only that the proxy passes them on unchanged
(`test/claude-app-needs.test.mjs`, with a made-up upstream: what real accounts answer is not tested). Duet, voice, Claude in Chrome and
cloud sessions do not exist in that mode. SSH sessions stay off: the proxy's address means nothing on another host.

## Automatic order

Accounts → **Auto order** sorts the accounts every minute so that quota about to expire unused goes first
(`src/server/auto-order.mjs`): a window that resets within 30 minutes with at least 3 % left up to the stop
rule, the earliest reset first, then by how far the weekly quota is behind its pace. It works by writing each account's `priority`. The priorities
from before are kept in `data/app-settings.json` and put back when it is turned off.

## Starting 5-hour windows early

The 5-hour window of a Claude account starts with its first message, so accounts used one after the other also reset one after
the other. Settings → Rotation → **Start 5-hour windows early** has the engine's keep-warm (`engine/src/warmer.js`) look every
10 minutes for accounts whose window is not running, and send each one short message to Haiku through Claude Code. The program is
found by `src/server/claude-program.mjs`, also when only an editor's extension brings it. It runs without the user's settings,
since an `ANTHROPIC_BASE_URL` there would send the message to the account in use, and it saves no chat.
Codex accounts, accounts without a 5-hour limit and those whose weekly quota is at the switch threshold are left out. One
that does not say when its window ends gets no second message for almost 5 hours (`engine/src/warm-limits.js`). The user's shared rules are added to these
messages too, as to every request.

## Stop when out of quota

Settings → Rotation → **Stop when out of quota** makes the proxy answer 429 once the chosen accounts are
out, instead of rotating on (`engine/src/stop-guard.js`, `stopWhenOut` in the config). Claude and Codex
requests are checked separately. Serving resumes when the quota resets. With "all", accounts that are signed
out or refused by the service count as out; when that is so for every one, the messages say that instead.

## Accounts that share a name

A Claude and a Codex account of one email have the same name. They are told apart by the `id` in the config, which the
engine also gives in its status and takes in place of a name in every command that names one account. Routes still go by name,
so one that names such an account means both. The page and Telegram pass the name
where it is unique, so that the engine's output stays readable, and the id where it is not.

## Ending the proxy

On macOS and Linux the app sends SIGTERM and goes; the engine saves by itself, up to 10 s when a sign-in is being
renewed. On Windows a signal ends a process at once, and a process takes its children with it. There the engine is
asked over IPC (`{ type: 'shutdown' }`), and the server and the desktop app wait for it, 14 s at most.

## Telegram

Settings → Telegram sends the final answer of each turn to the user's own bot, with the steps of
running turns (one message per turn, edited) and, optionally, quota alerts. In the chat that is open there, what
the agent writes on the way comes as messages of its own. Nothing is shown as code: long code is left out, and
tool calls are put into words (`src/server/words.mjs`).

- **Topics** (`telegram-topics.mjs`): the bot asks Telegram for topics in its window (`setMySettings`) and `getMe` says
  whether it has them. Then each chat gets a topic with its first message, what is typed there goes to its agent, and
  `/clear` removes that topic. While something from a topic is handled, `within` (`telegram-link.mjs`) holds the topic,
  and what is sent without a chat of its own goes there. A message of a chat that can get no topic goes into the main window
  with the name of its chat, never into another topic. Without topics the chats are listed and opened with a tap.
- **Rich messages** (`telegram-rich.mjs`): with topics, answers are sent with `sendRichMessage`. One over 500 characters shows
  its first paragraph and its last, and the rest under headings that open with a tap. One Telegram refuses is sent as text.
- **While it writes** (`telegram-live.mjs`): `route-wrapper.mjs` (editor) and `runner.mjs` (background) pass on the pieces of
  an answer, and they are shown as a draft, at most one a second for each chat. The final answer waits for a draft that
  is on its way. A tab that was open before an update shows steps only, until it is opened again.
- **Pinned quota** (`telegram-pinned.mjs`): one message in the main window, looked at every 20 s, with a new time at least
  every minute, so that an old one shows that the app is closed or the computer sleeps. A bot cannot hold the user
  from unpinning it, so it is pinned again. Telegram names only the newest pinned message, so for one the user pinned
  later it is pinned again once.
- **Which chats** (`src/server/chats.mjs`): the proxy lists the session ids it saw in the last hour
  (`GET /teamclaude/chats`), and each is looked up among the transcripts Claude Code and Codex keep in
  `~/.claude/projects` and `~/.codex/sessions`. The transcript formats are the CLIs' own and may change
  with their updates.
- **Other devices** (`src/server/tap.mjs`): their transcripts are not here, so the remote gateway reads
  the answers from the responses passing through it. The last five of each chat are kept, in memory only.
  No steps, no control.
- **The bot** (`src/server/telegram.mjs` joins its parts, which find each other in one object `t`): linked to one private chat through a one-time code (until then it
  only answers that its link has to be used, `src/server/telegram-unlinked.mjs`), and polled,
  so no port is opened. The token and the options are in `data/telegram.json`. `/chats` lists
  the chats, and tapping one opens it: its last turns are shown, what is typed goes there, and the bot takes its
  name (`setMyName`, which Telegram limits; it is retried when allowed) until `/exit`. What is sent is chosen in
  the app only; sounds are Telegram's own mute. A new link sends the answers of all chats. `/clear` deletes the
  messages in the bot's window only (`src/server/telegram-clear.mjs`), as far as Telegram lets a bot: up to 48 hours back.
  `/stop` stops the agent of the open chat, if writing to agents is allowed. What still waited for it is dropped, also
  in the program between the editor and Claude Code (`src/server/telegram-entering.mjs`), and the user is told how many.
- **Files**: when an answer names documents or pictures on this computer, buttons under it send them. Nothing is
  sent without a tap, and source code is not offered.
- **Quota alerts** (`src/server/quota-alerts.mjs`): 90%, the switch threshold, and the reset.
- **Quota on request** (`src/server/telegram-quota.mjs`): `/quota`, `/claude` and `/codex` word what the app's
  own page shows (`overview()`), so nothing is asked of Anthropic or OpenAI. A long list is one message in pages,
  and Refresh changes it in place.

Two things let Telegram act on this computer. They are on as soon as a bot is linked, which the page says before that, and
again whenever the app starts; the page has no switch for them. Turned off through the API they stay off until then.

- **Prompts** (`src/server/approvals.mjs`, `claude-hooks.mjs`, `hook-server.mjs`): a `PermissionRequest` HTTP hook in `~/.claude/settings.json`
  (copied to `data/claude-backups` first, removed when turned off). It asks only for followed chats in the
  pool. Claude Code shows its own dialog at the same time and takes the first answer; it does not close
  the hook's request when that is the dialog's, so the transcript is what tells. With the app closed the
  hook fails and Claude Code asks as usual. A request can be accepted or refused; Details shows the exact
  content. If the next of several questions cannot be sent, the rest is asked on the computer. Questions are asked one by one and answered with a button or by typing.
- **Model, effort, ultracode, mode**: in an open chat through the control requests the extension itself uses
  (`set_model`, `apply_flag_settings`, `set_permission_mode`), for that session only. They are read back, as an
  unknown value is ignored in silence. For a chat open nowhere the choice is kept in `telegram.json` and passed to
  its next run (not ultracode). Bypass permissions is not offered.
- **Open in an editor** (`src/server/routes.mjs`, `route-wrapper.mjs`, `route-link.mjs`): the extension's own setting
  `claudeCode.claudeProcessWrapper` has it start Claude Code through a small program, copied to the data
  folder. That passes everything through and adds lines of its own: a message from Telegram goes in as a user
  message, just like one typed in the editor, and shows there too. While the agent is at work Claude Code hands
  it over at the next step. The app and the program talk over `data/route.sock`, which only the user can open.
  With the app closed or gone, Claude Code starts as usual. A wrapper the user set is left alone. A chat that was open
  before the setting was there has no way in: its messages are kept, and go in when the chat is opened again or is open
  nowhere for 10 seconds (`src/server/telegram-tabs.mjs`).
  The app has such a chat opened again by itself, through a small extension of its own (`src/editor-helper`). It closes the
  chat's tab and opens it anew, so **text typed there and not sent is lost**. Only a chat with a waiting message is
  touched, and only while its agent is idle with no shell command or background agent running, and
  either its window is behind others or nobody has touched the computer for 10 seconds (macOS tells). A tab can hold
  several chats: one that no other tab shows has to be at rest as well. The app writes `data/reopen/<chat>.ask`, valid for 10 seconds;
  the extension in the window that started the chat answers in `<chat>.answer`, and both are removed afterwards.
  A chat in the side bar has no tab, so the extension reloads the window, once every chat in it is at rest, no Codex is at
  work in an editor, and nothing is debugged, run as a task, or would be lost (notebooks, terminals that are not kept). Where neither works (Windows, no answer in time) the user is told to reload it.
  The extension is packed into a `.vsix` and installed with the editor's own command line into the editors that start
  Claude Code through our program (`src/server/editor-helper.mjs`), and removed once an editor no longer does:
  disconnected, or writing to agents turned off. Only an editor noted in `data/reopen-chats.json` is changed that way, so
  a second copy of the app leaves the extension of the first alone. An editor only gets a changed extension when `version` in
  `src/editor-helper/package.json` differs, so **raise it with every change to the extension**.
  On Windows the extension needs an .exe: a launcher (`src/windows/claude-in-editor.cs`, built by
  `npm run build:windows`, put in place by `editor-program-windows.mjs`) that starts the program on a Node of its
  own, or Claude Code directly when something is missing. Instead of the socket there is a named pipe with a new
  name at each start; `data/route.json` tells it, with the key the app has to prove (`editor-door.mjs`). The
  setting is written only when a trial run of the launcher succeeds.
  How the launcher tells a chat from any other call is its weak point, and on Windows it is the only switch there
  is: it looks for the text ` --input-format stream-json ` in its raw command line. Extension 2.1.355 and 2.1.357
  were both read, and both pass those as separate words, so it matches. Two things follow, and were measured by
  running the launcher. An extension that one day writes `--input-format=stream-json`, or reorders the words,
  would quietly stop matching: Claude Code would still start, messages from Telegram would simply never arrive.
  And an argument whose own text contains those words, such as a one-off `-p "use --input-format stream-json"`,
  is taken for a chat and goes through `route-wrapper.mjs`; that is harmless, because it passes everything
  through unchanged, but it is why the switch cannot be made stricter by looking at quoting alone.
  What is typed in a followed chat on the computer is sent to Telegram as well (read from the transcript; the
  program says when to look), so both sides show the same conversation.
- **Open nowhere** (`src/server/background-runs.mjs`, `runner.mjs`): `claude -p --resume` in the same session, as a real prompt. The
  permission mode is `default`, whatever the chat's was, unless one was chosen in Telegram; prompts go there. If the chat is opened in
  the editor meanwhile, that waits until the run is over (40 seconds at most, then the run is stopped).
- **Open in a terminal** (`src/server/open-chats.mjs`): there is no way in, and two processes on one session
  lose messages. Where a chat is open is read from Claude Code's own list, `~/.claude/sessions`
  (`src/server/open-sessions.mjs`); only when a running Claude Code is not in it is the user asked. For versions without
  that list, background `SessionStart` and `Stop` hooks report the process each chat is open in. For a terminal the bot
  asks, and ends it (SIGTERM) before going on, but never while the agent is at work: looked at before asking and again
  before ending it (`src/server/open-elsewhere.mjs`). Waking the open session
  from a hook (`asyncRewake`) was tried and dropped: Claude is told that such text is not from its user.
- **The pool itself** (`src/server/telegram-pool*.mjs`): `/pool`, `/accounts`, `/proxy` and `/settings` show what the
  window shows, each in one message that is edited. Reading always works; a change needs writing to agents to be on and goes
  through `src/server/pool-actions.mjs`, as the window's endpoints do. Buttons (`pool:…`) carry the value to set and
  a hash of the account's id. A tap has no time in it, so it is answered first: when Telegram refuses that as too
  old, or cannot be reached, nothing is done. What is stored but not taken over by the running proxy is reported as
  that. Adding and signing in, keys, remote access and what Telegram may do stay in the app.
- **Where typing goes**: to the chat the user picked, until they pick another. A reply goes to the chat of its
  message and does not change the pick; when the bot no longer knows that message (after a restart, or beyond the last
  1000) it asks which chat is meant. Messages older than five minutes are not run. Messages are handled one after the
  other, but buttons at once (`src/server/telegram-updates.mjs`).
- **On the way** (`src/server/deliver.mjs`): one message at a time for each chat, in order, so that two programs never
  write one session. A message can be dropped until it is handed over (`src/server/telegram-waiting.mjs`). Turning the
  option off drops all that still waits, also in the program between the editor and Claude Code, and the user is told.
  Quitting does the same, but there is no time to tell: the number for each chat, never the text, is kept in
  `data/telegram-unsent.json` (mode 0600), and the user is told at the next start; it is kept
  until Telegram took that (`src/server/telegram-unsent.mjs`).
- **Waiting for the answer** (`src/server/telegram-sent.mjs`): a chat written to from Telegram is marked until its turn is
  over, also when it was stopped or ended without an answer. Until then its answer and prompts go to Telegram whatever
  the options say. Times are compared, as an answer from just before the message is not its answer. The end of a run in
  the background ends only the wait for that run, and a closed tab only the wait for what went into it; words it had not
  read yet are reported as not read. Claude Code writes many commands down in other words than were typed (`/review` as
  `/code-review`), so a command is not waited for in the transcript: one sent while the agent is at work waits for the end
  of the turns before its own. A path such as `/Users/me/x.txt` is no command. When the next turn begins at once, the
  end of the one before ends no wait.
- **Whose words** (`src/server/user-lines.mjs`): what waited while the agent was at work can become one line of the
  transcript: joined with line breaks when all was plain text, else as blocks of one message (seen with Claude Code
  2.1.356). Each message is reported once, and what came from Telegram is taken out.

`AP_TELEGRAM_API` points the bot at another Bot API server and `AP_ALERT_MS` sets how often quota is
looked at, for tests.

## Keep awake

The cup button in the header keeps the computer from sleeping while the proxy started by the app runs. The
screen may turn off, and closing a laptop's lid still puts it to sleep. The desktop app uses Electron's
`powerSaveBlocker`; from source it is `caffeinate` on macOS and `systemd-inhibit` on Linux.

## Global rules

Settings → Rotation → Rules holds Markdown files with instructions for every agent that goes through the pool: Claude Code, Codex, IDE
extensions and your remote devices alike. The proxy adds them to each model request, so a change applies
from the next request on, including in running sessions. Nothing is written to the agents' own files, and
agents that do not use the pool are not affected. The files' contents are copied into
`data/rules.json`, so add a file again after editing it. All files together may be 64 KB.

Versions up to 0.1.3 wrote the rules into a marked block in `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`.
Applying rules removes that block; the file is copied to `data/rules-backups/` first.

## Notes

- **Import from Claude Code** shares that login's refresh token with any other tool that holds it, and
  the two can invalidate each other. Prefer adding accounts with **Claude** (browser sign-in).
- Stopping the server also stops a proxy it started.
- The server binds to 127.0.0.1, checks the Host header and requires a token generated at each launch.
