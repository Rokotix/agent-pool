# Tests in the repo

Status: review. Written by: AGS.

## Understanding

Five dense scripts outside the repo check the Telegram side of the app. They move under `test/` as readable
`node:test` files that `npm test` runs, with every check kept. Nothing under `src/` changes. A check that
fails because of a fault in `src/` is reported, not loosened.

## Files

- `package.json`: `scripts.test`. `docs/development.md`: a part on tests.
- `test/format.test.mjs`, `files-named.test.mjs`, `editor-setting.test.mjs`, `prompts.test.mjs`: pure parts.
- `test/bot.test.mjs`: the bot with made-up transcripts.
- `test/agent-*.test.mjs`: the bot with the real `claude` against a fake API, split into scenarios that each
  have their own server, so they run side by side.
- `test/support/`: fake Telegram, fake API, app server in a throwaway folder, the `claude` program (print
  mode, editor, terminal), and a small Python program that gives `claude` a terminal.

## Decisions

- Every run gets its own HOME, data, Claude and Codex folders and free ports. The old script kept the real HOME.
- A terminal needs a pty, which Node does not have. The old scripts used `python3` for it; that is kept. The
  scenarios that need it are skipped, with the reason, when `python3` or `claude` is missing, and on Windows.
- `CL` still names the `claude` program; without it the one on `PATH` is used.
- The fake hook receiver of the old `cc/api.mjs` is not brought over: none of the five scripts uses it.

## Questions

None.

## Old checks and where each went

A check is one assertion or one wait with a time limit. The waits of `tgtest2.mjs` keep their labels. Numbers
are the order in the old script.

| Old script | Numbers | Count | Now in `test/` |
| --- | --- | --- | --- |
| `fmt.mjs` | all | 19 | `format.test.mjs` |
| `files.mjs` | all | 3 | `files-named.test.mjs` |
| `wrap.mjs` | 1-6 (editor setting) | 6 | `editor-setting.test.mjs` |
| `wrap.mjs` | 7-21 (prompts) | 15 | `prompts.test.mjs` |
| `tgtest.mjs` | 1-3 (proxy up, chat list refused) | 3 | `support/app-server.mjs`, `support/bot-world.mjs` |
| `tgtest.mjs` | 4-29 | 26 | `bot.test.mjs` |
| `tgtest2.mjs` | 1-3 (proxy up, linked) | 3 | `support/app-server.mjs`, `support/world.mjs` |
| `tgtest2.mjs` | 4-41, 150-151 | 40 | `agent-closed.test.mjs` |
| `tgtest2.mjs` | 42-60 | 19 | `agent-terminal.test.mjs` |
| `tgtest2.mjs` | 61-93 | 33 | `agent-editor.test.mjs` |
| `tgtest2.mjs` | 94-122 | 29 | `agent-editor-settings.test.mjs` |
| `tgtest2.mjs` | 123-141 | 19 | `agent-editor-closed.test.mjs` |
| `tgtest2.mjs` | 142-149 | 8 | `agent-prompts.test.mjs` |
| `tgtest2.mjs` | 152-181 | 30 | `agent-reading.test.mjs` |
| `tgtest2.mjs` | 183-192 | 10 | `agent-devices.test.mjs` |
| `tgtest2.mjs` | 182, 193-194 (of every message) | 3 | `checkEveryMessage`, run by every `agent-*` file |
| Total | | 266 | all kept |

What differs from the old scripts, without changing what is checked:

- An editor chat is started with `--permission-mode default`, as the extension does. The old script left it
  to the environment it ran in; in a clean one Claude Code starts in Auto and asks for nothing.
- The settings file of the editor is made up, and every run has a home of its own.
- The scenarios of `tgtest2.mjs` each link their own bot and make the chats they need.
