# IDEs found by a scan, connected in one step

Status: in work. Written by: AGP. Branch `feat/ide-scan`.

## Goal

1. Settings, Connect lists the editors that are on this computer: found by what they say about themselves (`product.json`), so
   any editor built on VS Code, also one Agent Pool never heard of. One that was removed and left its settings is not listed (macOS).
2. Connect is one press: no question, no manual install, no manual reload. New chats use the pool at once. Windows that are open
   load themselves again as soon as nothing in them would be lost. The same for Disconnect.
3. What could not be done is said in the row, with a button where pressing again can help.

## Context

- The Claude Code extension reads `environmentVariables` anew for every process it starts (read in 2.1.358): only chats and
  sign-in pages that are open already keep the old connection.
- `src/editor-helper` can load a window again, but looks only where our wrapper is set, and is installed only for Telegram.
- The user-data folder of an editor is `nameShort`, its extensions `~/<dataFolderName>/extensions`, its program `applicationName`.

## Design

- `editor-scan.mjs` finds the programs. `AP_EDITOR_ROOTS` replaces the places (tests: never a real editor).
- `editors.mjs` joins them with the known names. `ide.mjs` works on that.
- `window-switch.mjs`: installs the helper for the time it is needed, asks through `data/switch/<editor>/`, takes it out again.
  A window tells its process id, the app answers whether its chats rest (`window-rest.mjs`, shared with `reopen-chat.mjs`),
  the window loads itself again. Ends after an hour.
- Not on Windows: nothing there tells which chat is in which window. New chats work at once, and the row says what to do.

## Risks

- A window is loaded again under somebody's hands or work: the checks of the reopening are used, all of them.
- `product.json` of a foreign program names a folder outside: names with a path in them are refused.
- The real editor run by a test: roots and PATH are made up in every test.
- The owner's editor is connected already: nothing is changed by the update, so nothing is loaded again.

## Test cases

1. Known, unknown, renamed, in a subfolder, two copies, broken or hostile `product.json`, another Electron app, none.
2. Windows and Linux layouts, with the version folder, with the program on PATH only.
3. Removed editor with left-over settings: not listed on macOS, but listed while it is connected.
4. Unknown editor: connect, restart, disconnect; the file is as before.
5. Connect over another proxy: one request, no question; Disconnect puts it back.
6. Extension missing: installed; install fails: said, and Connect can be pressed again.
7. Switch: window at rest, at work and later at rest, in use, other editor's window, window opened after, no window, helper that
   cannot be installed, old helper that does not answer, app quits, second Connect meanwhile, nothing changed.
8. Real VS Code on Linux.

After the first review:

9. Not loaded again: a window of another computer, one without a chat from before, editors with an agent of their own.
10. Held back: a chat that began or did something since the app looked, Codex without Telegram, a Claude Code not in the list.
11. The processes cannot be listed at first; Windows, which has no such list; `claude` in a terminal.
12. An unknown editor that is gone while connected; two connects at once; a program of the same name; quit, then Disconnect.
