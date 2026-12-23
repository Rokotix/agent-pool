# The proxy as a process of its own

Status: approved. Written by: AGP. Step 2 is done. The other code starts after `refactor/split-server` is merged; file names below are those
after it.

## Goal

Agent Pool can quit, start, crash and update itself without cutting the proxy the agents on this computer work through. Done means:

- An answer that is being streamed while the app quits, crashes or is replaced arrives whole.
- After the app starts again it shows, controls and stops the proxy that was already running.
- A new version of the proxy takes over the port with no refused connection; the old one finishes its open answers.
- The proxy starts with the app, unless the user stopped it.
- No sign-in is lost, and no process stays behind after uninstalling.

## Context

Trials ran on macOS (arm64), Claude Code 2.1.356, a fake API and made-up accounts. "Concluded" was read in code, not tried.

**Today.** `main.cjs` forks `server.mjs`, which spawns `engine/src/index.js server --headless` with its output on pipes.

| What ends the app | What happens to the proxy |
|---|---|
| Quit, update, SIGTERM | Seen: ends within 22 ms, the open answer is cut. Nothing starts it again |
| Crash (SIGKILL) of the server | Seen: goes on, but the app opened again says "outside the UI", and Stop answers 409. Its next log line ends it (EPIPE) |
| Sign-out, shutdown | Concluded: the system ends it. Sleep only freezes it |

What relies on the child: `proxy.running`, `pid` and `startedAt` in the overview, keep awake, the Start and Stop button, the log stream,
`shutdown.mjs`. Remote access, Telegram, auto order and quota alerts live in the server, so they stop with the app and are not part of this.

**Claude Code while the proxy is away.** It retries by itself, first after 0.5 s, then with doubled waits up to about 35 s.

| Away | Idle, then a message | In the middle of an answer | In the middle of a tool call |
|---|---|---|---|
| 1 s | answered 0.7 s after the return | asked again from the start, 0.4 s | asked again, 0.9 s, the tool ran once |
| 5 s | 3.7 s | asked again, 4.0 s | 4.9 s, once |
| 30 s | 3.6 s | asked again, 7.6 s | 5.7 s, once |
| 120 s | 18.5 s | not tried | not tried |
| 240 s | gave up after 181 s with an error | gave up after 141 s | not tried |

A cut answer is never continued: it is paid for twice. Refusing new requests until the old ones are done would fail chats after 2 minutes.

**The packaged app.** Seen with a stand-in bundle of Electron 45 on macOS, also when opened through LaunchServices: the helper program in
Node mode, started `detached`, outlives quit and crash of the app. With the bundle moved, replaced and deleted under it, an open answer
arrived whole and 200 of 200 new requests worked. Opening the new app beside it works.
Concluded: `.deb` behaves the same. The Windows installer ends every process started from its folder (`KILL_PROCESS` in electron-builder's
`allowOnlyOneInstallerInstance.nsh`), so there a proxy cannot live through an update. An AppImage runs from a mount that may go with the
app.

**In memory only in the engine:** which account a session is kept on, session pins, the current account, renewals under way, and up to a
minute of quota and usage figures. After a restart 8 of 12 sessions changed account, with `persistSessionAffinity: true` none did.

**Two engines on one sign-in (the main risk).** The engine renews a token 5 minutes before it ends, and knows only its own renewals.

| Trial | Today's engine | With a lock file and a second look at the config |
|---|---|---|
| Both renew at once, or 0.8 s apart | the same token sent twice, the second refused, "needs re-login" | sent once, both go on |
| The same, server ends the sign-in on reuse | the account is signed out | sent once, both go on |
| Token not due | nothing happens | nothing happens |

Two faults that exist today came up: quitting during a renewal, and a renewal on a full disk, both leave a used-up token in the config, so
the account needs a new sign-in after the next start. How the real services treat a reused token was not tried.

## Design

Tried: the detached process, the hand-over and the lock, as prototypes. Not tried: the control channel with its proof, and the self-check.

**Chosen: a detached process, and the old one hands its listening socket to the new one.** Node does both (`spawn` with `detached`,
`child.send(message, server)`). Seen in a prototype: 5 hand-overs under 30 clients, 1280 requests on kept and 1049 on new connections, none
failed; a sixth to a broken version left the old one serving. The same between Node 26 and Electron's Node 24. Four real Claude Code chats
over 5 hand-overs: no retry, no error. A hand-over takes 0.2 to 0.9 s; a proxy takes about 75 MB, twice while the old one finishes.

| Other design | Why not |
|---|---|
| A service (launchd, systemd, Task Scheduler) | Stays behind when the app is dragged to the trash; three systems to install and repair |
| A small relay on the port, engines behind it | Every byte goes through one more process, which needs updates too |

**Parts.** `src/proxy/` is the proxy's own process:

| File | Job |
|---|---|
| `proxy-main.mjs` | Entry: opens the log, loads the engine, starts the control channel, ends itself when the app is gone |
| `control-server.mjs` | Control channel: `status`, `stop`, `finish`, `handOver` |
| `hand-over.mjs` | Starts the next version and gives it the socket |
| `proxy-record.mjs` | `data/proxy.json` (0600): process id, its start time, version, port, protocol number, a random secret |
| `proxy-log.mjs` | `logs/proxy.log` (0600), 5 MB and one older file. A failed write is ignored: seen, on a full disk it ends the engine |

In the app, `src/server/proxy-control.mjs` is the client, and `proxy-process.mjs` keeps its functions but works over it.

**Changes in `engine/`**, needed because they concern its insides: `refresh-lock.js` and one call in
`CredentialSync.coordinateRefresh`, which the proxy and the engine's commands both pass; `pool-host.js` (one object) and five places in
`index.js`: take a socket instead of a port, say when it listens and is ready, no refusals and no state written while handing over.

**The lock** (step 2, `engine/src/refresh-lock.js`). A renewal takes `agent-pool.json.<hash of the refresh token>.refresh`, which holds 64 KB
or more so that a full disk is noticed before the token is used. It reads the account from the config again: a token somebody else renewed,
or a new sign-in, is taken over, whatever its end date. The new token is saved before the lock goes, to every row with that sign-in, never
over one that arrived meanwhile.
A lock is broken at once when its process is gone, else after 30 s without a sign of life (the holder touches it every 2 s). That is counted
in time spent looking, not by the clock. A renewal gets 45 s with all its tries (it was up to 91 s), and
nobody waits longer than 60 s for the lock. Then comes the waiter's own renewal: when the token endpoint never answers, a request with an
expired token waits about 90 s (measured: 92 s), at worst 105 s. A token that still works is used meanwhile. A lock that cannot be removed is passed over.
When the config cannot be saved, nothing is renewed: the account works until its token expires, and again from the moment it can be saved.

**Finding and proving.** The proxy listens on `data/proxy.sock` (Windows: a named pipe with a random name). Each side sends a random
number and gets it back signed (HMAC) with the secret in `proxy.json`; the secret itself is never sent. Only then does the app count the
proxy as its own and send its API key to the port. The process id proves nothing by itself.

| The app starts and finds | It does |
|---|---|
| Proof, same version | Uses it |
| Proof, other version, newer or older | Hand-over |
| Proof, unknown protocol number | `finish`, then a start of its own |
| No proof, port free | Removes the stale file and starts the proxy, if it is meant to be on |
| No proof, port taken | Starts nothing, sends no key, names the port and the process, and says what to do |

**Hand-over.** The old one saves its state, starts the program named by the app (with the app's environment) and gives it the socket. When
the new one says it listens, the old one stops accepting, finishes open answers for at most 15 minutes and writes no more state. If the
new one fails or needs over 10 s, it is ended and the old one goes on. What the old one learns about quota after that is lost, until the
next answer.

**Who may stop it:** the app with this data folder, and the proxy itself. `stop` waits 10 s for open answers and for every renewal under
way.

**Quit.** The proxy stays. The first Quit with a running proxy asks: "Keep the proxy running" (default) or "Stop it too", and remembers it;
the menu always has "Quit" and "Quit and Stop Proxy". The text says that remote devices, Telegram and keep awake stop with the app.
Without the app it shows in the activity monitor as "Agent Pool Helper"; opening the app shows and stops it. After a restart of the
computer it comes back with the app, not before. Only an app in a fixed place leaves the proxy running: not from a `.dmg`, not
translocated, not an AppImage.

**Uninstalled, moved, or gone back to an older version.** Once a minute the proxy looks for its own entry file inside the app. Missing 3
times in a row: it finishes and ends. The older app has no such file, so the port is
free again after about 3 minutes; until then it shows "outside the UI". The Windows uninstaller ends it at once.

**Updates.** macOS and `.deb`: the proxy is left alone and the new app starts the hand-over. Windows, AppImage and the `.dmg` way:
`finish` for at most 60 s, install, start again; chats retry meanwhile, as they do for about 2 minutes.
**The first update** from a version without this: that app stops its proxy itself, so answers are cut once more, and the new app starts the
proxy (on by default when there is an account). The chats retry.

**API and screen:** `/api/overview` keeps `up`, `managed`, `pid`, and gains `proxyVersion` and `finishing` (open answers of the old one).

## Risks

| Risk | Prevented by |
|---|---|
| An account signed out by a double renewal | The lock, in place and released before two engines can ever run; cases 1 to 6 |
| Hung proxy: accepts, answers nothing, ignores SIGTERM (seen) | No answer on the channel for 60 s: SIGKILL, only when id and start time match the record, then a new start |
| Accepted: the holder is killed, or its answer comes after the 10 s of a quit, when its request has left | The old token is used up and the new one is lost: sign in again. No lock can prevent it |
| Accepted: the holder is frozen for over 30 s (SIGSTOP, a debugger) after its request has left | Its lock is broken, also by the renewal of any other account, and the old token sent again, which can cost the sign-in. A computer that sleeps freezes both, and that time does not count |
| Later: a drain of over 5 s (`drainTimeoutSeconds`, not set by the app) | The app ends the engine 15 s after Stop, so what the drain leaves for a renewal is short |
| Later: an account that reads its sign-in from a file (`importFrom`) | Between its row and the file only the end dates decide, as before the lock |
| Sleep taken for a hang | Checks count only when the app's own timer ran on time |
| Reused process id, stale file | Proof over the channel; before a kill also the start time |
| New version broken | The old one goes on, and the app says so. Both broken: the app shows the log and the way back to the older release |
| Crash of the proxy | App open: started again, 3 times in 5 minutes. App closed: it stays off until the app opens |
| Disk full | No renewal without a lock file, log errors ignored: seen, 52 of 52 requests answered and the sign-in kept |
| Another user or a web page | Folder 0700, socket and files 0600, signed greeting, no control over the HTTP port |
| Keys in the process list or logs | Arguments are paths only, the environment holds none; the engine logs account names, so its log is 0600 |

## Test cases

With `test/support/` and a fake token endpoint that refuses reused tokens. No real account.

1. Two engines, token due, asked at once: one renewal, both answer. 2. The same 0.8 s apart. 3. The holder of the lock is killed before its request has left.
4. An engine command renews beside the proxy. 5. Stop during a renewal, also with two signals: the new token is on disk, and no other renewal starts. 6. Disk full: no renewal, no crash.
7. App quits, crashes, and its folder is replaced, each during an answer: it arrives whole.
8. App starts again: same process id, status, log, Stop works.
9. Hand-over under 30 clients: none fail, an open answer arrives whole, the old process is gone afterwards.
10. The new version does not start, or starts too slowly: the old one serves on.
11. An open answer longer than the limit: cut at the limit, the old process ends.
12. A stranger on the port: no key sent, clear message. 13. Stale `proxy.json`, reused process id, wrong secret, foreign socket: nobody is
killed.
14. A stopped process (SIGSTOP): replaced after 60 s; an app that slept replaces nothing.
15. App folder deleted, moved, or older version there: the proxy ends within 5 minutes; not during a swap.
16. Quit and Stop, Stop, the remembered answer, proxy left off by the user: off after the next start too.
17. Two starts at once: one proxy, one record. 18. Files are 0600, no key in arguments, log or record.
19. Sessions keep their account over a hand-over. 20. Real Claude Code, 4 chats with tools over 5 hand-overs: no retry, each tool once.
21. Update from 0.2.6 to the new version, and back. 22. On Windows and Linux: 7, 8, 9, 15, 16 and an update with the real installer.

## Work

| # | Task | Level | Files | After |
|---|---|---|---|---|
| 1 | **First step, helps at once:** the proxy starts with the app unless stopped, and quitting waits up to 10 s for open answers (for renewals it does already, case 5). Sessions keep their account | AGP | `proxy-process`, `app-settings`, `pool-config`, `shutdown`, `config-edit` (`.mjs`), `main.cjs` | split |
| 2 | Done: the renewal lock and the wait for it, cases 1 to 6 | AGP | `engine/src/refresh-lock.js`, `credential-sync.js`, `index.js`, `UPSTREAM.md` | - |
| 3 | The own process and its channel | AGP | `src/proxy/*`, `engine/src/pool-host.js`, `index.js` | 2 |
| 4 | The app finds, starts, watches and stops it | AGP | `proxy-control`, `proxy-process`, `overview`, `awake` (`.mjs`) | 1, 3 |
| 5 | Quit choice, menu, texts, "finishing" on the page | AGS | `main.cjs`, `src/ui/` | 4 |
| 6 | Hand-over | AGP | `src/proxy/hand-over.mjs`, `proxy-process.mjs` | 4 |
| 7 | Updates per system | AGP | `updates.cjs`, `main.cjs` | 6 |
| 8 | Tests 7 to 20 after the first example, `docs/development.md` | AGS | `test/proxy-*.test.mjs` | 6 |
| 9 | Trials on Windows and Linux, cases 21 and 22 | AGP | - | 7 |

After step 1 an update is a pause of some seconds that chats bridge by themselves; answers longer than 10 s are asked again.
On Windows step 1 only restarts the proxy: a signal ends a process there at once. Steps 3 to 7 are released together.

## Questions and answers

Decided by the lead, 2026-12-23:

1. May the proxy stay after "Quit"? Yes, with the question at the first Quit.
2. Windows and AppImage: a pause during an update? Yes, enough at first.
3. Remote devices, still cut when the app quits: a feature of its own, later.
4. Steps 1 and 2 go into a build of their own on the owner's computer. A public release waits for the owner's word.
