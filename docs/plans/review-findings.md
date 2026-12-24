# Faults found in the review of 2026-12

Status: in work, on branch `fix/review-findings`. Written by: AGP. Deleted when merged.

## Goal

The faults below are gone, each with a test that fails without its fix. Done: all tests pass on macOS and Linux, the Windows job of CI passes.

## Faults and fixes

1. Windows: Stop and Quit end the engine at once, so a renewed sign-in is lost. The app asks over IPC there, and waits for the engine
   to end, because Windows ends the children of a process with it.
2. The stop rule does not stop when every chosen account needs a new sign-in. It stops, and says so.
3. Notes (toasts) are drawn under the pages and dialogs. They go on top.
4. A Claude and a Codex account with one name are taken for each other. Accounts are told apart by id; the engine takes an id as a name.
5. "Sign in again" of a Codex account signs in to Claude. It runs the Codex sign-in; an API key has no such button.
6. Two starts at once leave a proxy that nobody can stop. The second is refused.
7. An answer of the proxy that breaks off is waited for forever. It counts as no answer.
8. Windows: the Claude Code extension cannot be installed, as `code.cmd` needs a shell.
9. Updater: a disk error hangs the download; an installer that does not start leaves the app without its server. Both are shown.
10. Telegram: half an emoji makes Telegram refuse a message, which is then lost. Text is made whole before it is sent.
11. Telegram: "used up (72%)" and "has reset" when only the threshold is why. The words follow the figures.
12. Telegram: a Stop button pressed while the app was off stops newer work later. A tap that is too late does nothing.

## Risks

- `engine/` serves the agents of the owner: its changes are small, additive, and tried in a copy with a request through it.
- On macOS and Linux stopping stays as it is (SIGTERM). Quitting on Windows can take up to 14 s, only while a sign-in is renewed.
- An id is tried before a name, exactly, so what worked by name works as before.
