# Messages from Telegram into VS Code on Windows

Status: in work. Written by: AGP.

## Goal

On Windows a message from Telegram reaches the Claude Code chat that is open in VS Code, as on macOS and Linux. Done means:

- A message goes into the open chat, and what the agent answers and asks goes to Telegram, without closing the tab.
- Claude Code always starts from the editor: with Agent Pool closed, being updated, uninstalled, or with parts of it missing.
- Nobody but this user can make Claude Code act through it, also when another user of the computer tries.
- No window flashes and no process stays behind when a tab is closed or killed.
- Where it does not work, the Telegram page says so, and that a chat open in the editor must be closed first.

## Context

Read in the installed extension (2.1.355, `extension.js`; the macOS and Windows builds share this code):

- `claudeCode.claudeProcessWrapper` is used as it is as the command: `spawn(wrapper, [<bundled claude.exe>, ...arguments], { stdio: ['pipe',
  'pipe', 'pipe'], windowsHide: true })`, without a shell. A script (`.cmd`, `.ps1`, `.js`) cannot be started that way, an `.exe` can, also
  from a path with spaces or accents. Its help text says: "The program gets the path of the bundled Claude Code as its first argument".
- A chat has `--output-format stream-json --verbose --input-format stream-json` among its arguments, as separate words. Other calls through
  the wrapper (`workspace-trust` and more) do not, and need only be passed on.
- To end a chat on Windows it closes stdin, waits 2 s, then 5 s more, then `kill('SIGKILL')`. That is `TerminateProcess` of the wrapper only:
  nothing in it runs any more, and its children are not ended by it.
- A wrapper that is missing or cannot be run is a clear error in the chat ("Its process wrapper can't be found or run"), but Claude Code does
  not start. So the setting must never point to a program that was not seen working.

Read in electron-builder (`allowOnlyOneInstallerInstance.nsh`): the installer ends every process whose program lies in the folder it installs
to, or by the name `Agent Pool.exe`. A wrapper that runs on `Agent Pool.exe` would end the agent in every open tab at each update.

Named pipes: `net` creates them with the default rights: this user, administrators and the system may write, everybody may read. Their names
are visible to all, and anybody may create one whose name is free, for example after Agent Pool has quit.

## Design

**Three files in the data folder**, outside the installation, written when "Send messages to agents" is turned on and at each start:

| File | What it is |
| --- | --- |
| `claude-in-editor.exe` | The launcher (about 10 KB), set as `claudeProcessWrapper`. `src/windows/claude-in-editor.cs` |
| `claude-in-editor.txt` | What it starts: the paths of Node, `route-wrapper.mjs` and `route.json` |
| `node-<version>.exe` | The official Node, as on nodejs.org, signed by the OpenJS Foundation |

**The launcher.** C#, because its compiler (`csc.exe`) and what it needs to run (.NET Framework 4) are part of every Windows 10 and 11: nothing
is installed to build it, and one command builds it on a runner and on a developer's computer. It

1. takes its own command line from Windows and passes on everything after its own name unchanged, so no argument is quoted anew;
2. starts Node with `route-wrapper.mjs` for a chat; for any other call, or when a file is missing or Node cannot be started, Claude Code itself;
3. hands its stdin, stdout and stderr on as they are, so that no byte passes through it;
4. ties the child to its own life with a job object (`KILL_ON_JOB_CLOSE`), so that being killed ends the child. `SILENT_BREAKAWAY_OK` keeps
   what the child starts out of that job. Node does the same for Claude Code. What the agent left running lives on, as without us;
5. returns the child's exit code. Signals do not exist on Windows.

It is a program without a console (`winexe`) and starts the child with `CREATE_NO_WINDOW`: nothing can flash.

| Other design | Why not |
| --- | --- |
| Run `route-wrapper.mjs` on `Agent Pool.exe` | Every update ends the agents in open tabs, see above |
| A single file made of Node and our script | 80 MB for each change of the script, and our change breaks Node's signature |
| The whole wrapper in C# | Two programs that must speak the same protocol |
| `node.exe` as the wrapper, with `NODE_OPTIONS` | The variable reaches every Node program the agent runs |
| Node from the editor itself | Depends on settings of each editor's build; where they differ, it opens a window |

Price: the Windows installer grows by an estimated 25 MB, and the data folder by about 85 MB.

**Building.** `scripts/build-windows-launcher.mjs` compiles the launcher and copies the Node it runs on, with its licence, to `build/windows/` (in
`.gitignore`). `npm run dist:win` runs it first, so the release workflow needs no change. From source it has to be run once by hand.

**The pipe.** At each start the app makes a pipe with a random name and a random key, and writes both to `route.json` in the data folder. The
program in the editor reads that file at every try to connect. It sends a random number first, and does nothing until the app has answered with the
HMAC of it. So a pipe that somebody else made under an old name gets a number and nothing else, and cannot give orders. The key is never
sent, since everybody may read the pipe. Writing to the app's pipe is limited by Windows to this user, administrators and the system.
macOS and Linux keep their socket file, and their wrapper works as before.

**Turning on.** The files are put in place, then the launcher is run once through the whole chain with a harmless program. Only when that
answers is the setting written. Otherwise it is taken out of the editors, and the page and the bot treat chats in editors as out of reach.
The same happens at each start of the app, so a launcher that antivirus took away is put back or the setting goes.
A file in use cannot be overwritten, but it can be renamed: an old launcher is moved aside and deleted at a later start.

## Risks

| Risk | What prevents it |
| --- | --- |
| Claude Code does not start | The setting only after a successful trial; the launcher falls back to Claude Code itself; it lives outside the installation, so quitting, updating and uninstalling do not touch it (the uninstaller leaves the data folder) |
| Antivirus or Smart App Control takes the launcher away | The extension shows its error until Agent Pool is started again or the setting is removed. This risk stays |
| SmartScreen | Asks only about files marked as downloaded; these are written by the app. The installer itself is asked about, as today |
| AppLocker and similar | They already keep Agent Pool itself from running, which is installed per user |
| Another user of the computer | Random pipe name, the proof, default rights of the pipe, key in the user's profile |
| `AP_DATA_DIR` in a folder others can read | Only from source. The accounts and the bot token lie there too. Not for shared computers |
| A very long command line | Over 32,000 characters: Claude Code itself is started |
| Remote desktop, WSL and SSH windows | The setting is per machine: the extension runs there with its own settings, nothing changes |

## Test cases

On Windows (`windows-latest`), in a job of its own:

1. A chat: arguments with quotes, spaces, backslashes, accents and an empty one arrive unchanged; input, output, errors and exit code pass.
2. Not a chat: the program starts directly, without Node.
3. The list of files, Node or the script missing: the program still starts.
4. Folder with spaces and accents.
5. The launcher is killed: Node and the program are gone within seconds. What the program left running lives on.
6. A message goes in from the app through the pipe, and the turn's end is reported.
7. The app quits and starts again with another pipe name: the open chat connects again.
8. Turned on: the files are there, the setting points to the launcher. Turned on again while a launcher runs. Launcher replaced while in use.
9. The launcher does not run: no setting, and the page says so.
10. No window: the launcher is built without a console (read from the file's header).
11. The whole app with a fake Claude Code: message, answer, stop.

Everywhere: 12. a pipe without the right key gets nothing but the number, and its orders are not followed. 13. a silent one does not hold up
Claude Code for longer than 2 seconds. 14. the page's words with and without a way into editors.

By hand on a real Windows, with the real extension: a chat, a tab closed, VS Code killed, an update of Agent Pool with a tab open, uninstall.

## Work

| No | Task | Files |
| --- | --- | --- |
| 1 | Pipe and proof | `editor-door.mjs`, `routes.mjs`, `route-wrapper.mjs` |
| 2 | Launcher and its build | `src/windows/claude-in-editor.cs`, `scripts/build-windows-launcher.mjs`, `package.json`, `electron-builder.config.cjs` |
| 3 | Putting it in place, and saying when it does not work | `editor-program.mjs`, `editor-program-windows.mjs`, `telegram-hook.mjs`, `open-elsewhere.mjs`, the page |
| 4 | Tests and the job | `test/windows-*.test.mjs`, `.github/workflows/test.yml` |

## Questions and answers

- Is 25 MB more for the Windows installer acceptable? Recommended, so that updates do not end the agents. Without it the launcher can run on
  `Agent Pool.exe`: one path changes, and every update ends the chats that are open in an editor.

## The order the branches of 0.3.1 go in

**This order is not a preference.** `ci/windows-job` names seven test files in the Windows job, four of which exist
only on the other branches (`windows-launcher.test.mjs`, `editor-pipe.test.mjs`, `editor-pipe-windows.test.mjs`,
`editor-program-windows.test.mjs`). Pushed or merged on its own it makes `node --test` exit non-zero and the Windows
job red; and its three `telegram-*` files are still skipped whole on that branch, so even a green run would prove
nothing. So:

1. `fix/windows-hardening`
2. `test/windows-editor-unskip`, `test/windows-launcher-args`, `docs/windows-notes` — any order
3. `ci/windows-job` — last

All five were merged together into a throwaway branch to check this: no conflict at any step, and on the merged tree
the Windows job's own command gives 41 tests, 34 passed, 0 failed, 7 skipped, with `try-windows-editor.mjs` green.

## Open

- Written as tests since: odd words and very long input, missing files beside the launcher, putting the launcher in
  place while it runs, a launcher that does not run, and somebody else at the pipe's name. Still not covered by a
  test: a folder with spaces and accents, and a job object that Windows refuses, which cannot be made to happen here.
- Left out: looking every minute whether the launcher is still there.
- `windows.yml` is gone; its trial is a job of `test.yml`, which Release calls, so every release runs it.
