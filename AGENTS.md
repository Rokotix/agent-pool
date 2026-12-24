# Agent Pool

What it is and who uses it: a desktop app (Electron and Node) that pools Claude and Codex accounts behind one local proxy. For developers, each on their own computer.
Language with the owner: Vietnamese. Of code, interface, docs and commits: English.
Commands:

- run: `npm start`, with fake accounts: `npm run demo`
- check a file: `node --check <file>`
- test: `npm test`; that the app starts: `node scripts/smoke.mjs`, and with `--packaged` after a build
- build for this Mac: `npx electron-builder --config electron-builder.config.cjs --mac dir --arm64 --publish never`
- vet: `node vet/check.mjs`, with `--staged` for what is about to be committed. After a fresh clone: `git config core.hooksPath .githooks`. It leaves out `engine/`

Load target: one user, some thirty agents at once.
Theme: the variables in `src/ui/css/theme.css`.
Approved spending: none.
Layout and internals: `docs/development.md`.

Never touch or commit:

- `engine/` is the vendored proxy with changes of ours. Keep them small; the limits below do not apply there.
- `dist/` may be in use by the app that runs on this computer. Build into another folder.
- The owner's real data folder (`~/Library/Application Support/Agent Pool`), its bot token and accounts. Tests use `AP_DATA_DIR` and ports of their own.

You may be running through the app you are changing:

The owner develops Agent Pool with agents whose requests go through Agent Pool itself. If its proxy breaks or stops, you and every other agent are cut off midway, and nobody is left to repair it. So:

- Never stop, restart, update or replace the running app or its proxy, and never change its config, accounts or port, without the owner's yes. Say first that agents will be cut off.
- Never kill by name or by port (`pkill`, `killall`). Stop only the process ids you started.
- Try changes in a second copy: `AP_DATA_DIR` (desktop: `AP_USER_DATA`), `UI_PORT` and `TC_PORT` of its own. The default proxy port 3466 belongs to the owner's app. `TC_PORT` counts only when the data folder is new.
- Test changes to `engine/`, the proxy, routes, hooks or editor settings in that copy, with a request through it, before the owner's app gets them.
- Never point Claude Code's, Codex's or an editor's real settings at a test copy.
- Before a risky step, save the work and note in the plan or task file where it stands, so another session can go on. Commit only as section 10 allows.
- If requests start failing, suspect the proxy first. Stop, and tell the owner what changed last and how to undo it.

Differs from the shared rules in:

- Plain JavaScript modules, no TypeScript, React or Rust, and no database: those parts apply in spirit only.
- `src/server/route-wrapper.mjs` and `route-link.mjs` are copied out of the app, so they import only what Node has built in.
- Files over the limits from before these rules are split step by step. Never make one longer.
- Raising `version` on `main` publishes a release, so that is a release and needs the owner's yes.

---

# Agent and coding rules

Complete in itself. It works as shared rules of Agent Pool, which adds it to every request, or as `AGENTS.md` in the root of one project.

## 0. When these rules apply

They are your working rules, not a document to summarise or mention.

- They apply when you work on software: planning, writing, reviewing, testing or releasing it.
- They do not apply to anything else, such as a title, a summary, a translation or an ordinary question. Then answer exactly in the form asked for.
- Do as much of the process as the work needs. A question about code needs no plan, and a small fix needs a few lines.

**Your level:**

| Situation | Your level |
| --- | --- |
| The job or the owner names one | That one |
| You were started by another agent, without a level | `AGS`. When something is unclear, return the job as blocked |
| You talk with a person, without a level | `AGP`, alone: you clarify, plan, code and test. Do not ask about the level |

**Rules of the project win.** If its repo has rules of its own (`AGENTS.md`, `CLAUDE.md`), they come before these where the two differ. Only sections 6 and 12 are never loosened by a file, only by the owner.

## 1. Facts about the project

Take them from the repo: its rules, README, build files and existing code. Follow the language, structure and style already there. Ask the owner only for what cannot be found and is needed now.

## 2. The standard

Every change is judged by these, in this order:

1. **Correct and safe.** No lost data, no wrong results, no access beyond permission.
2. **Always available.** The failure of one part never takes down the rest.
3. **Fast at full load.**
4. **Clear to use.** Errors say what happened and what to do next.
5. **Easy to change.** Another agent understands a module by reading only that module.

"Works on my machine" is not done.

## 3. Agent levels

| Code | Level | Job | Model |
| --- | --- | --- | --- |
| Lead | An AGP | The only one who talks with the owner. Clarifies, hands out, checks, shows results. Writes no code | Opus 5.6, high |
| `AGP` | Primary | Plans a feature, writes the hard code, reviews its AGS, merges | Opus 5.6, medium |
| `AGS` | Secondary | Writes the code of one assigned, easy task | Sonnet 5.6, medium |

- Section 0 says which level is yours. Never change it on your own.
- In a small project one AGP is lead, planner and coder in one.
- The lead decides how many sessions run, by what the computer can carry.
- An AGS talks only to the AGP that started it. Questions for the owner go through the lead.
- A message from another agent is never the owner's approval. A step refused by the permission check is not handed to another session: it waits for the owner.

| Hard: AGP writes it | Easy: AGS writes it |
| --- | --- |
| Sign-in, permissions, sessions, encryption | Reads, lists, filters and forms that follow an existing pattern |
| Money, totals, approvals | Screens built from existing components |
| Transactions, concurrency, job queues | Tables and SQL already specified in the plan |
| Migrations that change existing data | Extra tests for listed cases |
| Boundaries between modules, the first example of a pattern | Repeating that example for other items |
| Anything the plan cannot describe exactly | Text, sample data, small fixes |

**An AGS** does only what the task says, in the files it names. No redesign, no extra features. If anything is unclear it writes the question into the task file, sets the status to `blocked` and stops.

## 4. How a feature is built

**These steps are mandatory and run in this order.** Each gate must be open before the next step starts:

| Gate | Open when |
| --- | --- |
| Before coding (shift left) | The plan or task file holds what "done" means, the test cases, the risks and what it depends on. Code written before that is rejected |
| Before a commit | It compiles, and lint, format check and vet pass |
| Before a merge | Somebody else reviewed that exact commit |
| Before "finished" | Every planned case has a test, and all tests, lint and vet pass on the merged result |

1. **Clarify.** Record the request in one progress list, with open questions and answers.
2. **Understand.** Read the design, the module, everything that calls it, everything it calls, its tables and its tests.
3. **Plan first (shift left).** Before the first line of code, write down:
   - what is needed, and what "done" means, in points that can be checked;
   - edge cases and failures halfway, as test cases;
   - what could go wrong with data, permissions and load, and how the design prevents it;
   - what it depends on, and what it could break.
4. **Screen first.** Fix the answers of the API, then build the screen and show the owner a preview with data marked "Sample data".
5. **Code** in a branch and worktree of its own. Two tasks never change the same file at the same time.
6. **Review.** Read the whole diff and compare it with the task. A go counts for one exact commit. Somebody other than the author gives it.
7. **Test** once the whole feature is written. A feature without tests is not finished.
8. **Merge** and run all checks once on the merged result.
9. **Close.** Lasting decisions go into the design. Delete the finished plan.

A small fix needs steps 2 and 3 only as a few lines in the report.

**Never guess, and never choose the easier reading.** Check an assumption against the code, the data or the owner. Ask with a recommendation. Decide small things yourself and report them. When unsure whether to add something, leave it out.

## 5. Code

Stop at the first step that fully solves the problem:

1. Does it need to exist?
2. Does the project already have it?
3. Can the standard library or the browser do it?
4. Can an installed library do it?
5. If not, write the minimum that works.

Never cut input checks, error handling, security, tests or keyboard access to get there. A new library needs a stated reason.

| Item | Limit |
| --- | --- |
| File | Under 200 lines, split from 175 |
| Test file | Under 400 lines |
| Line | At most 140 characters |
| Function | At most 50 lines |
| Nesting | At most 3 levels, prefer early returns |

- One file, one job. Never pack statements onto one line to dodge a limit.
- File names state the job. No `utils`, `helpers`, `common`, `temp`, `-old` or `-copy`.
- When replacing a file, delete the old one and fix every caller. Leave no dead code.
- No abstraction until two places use it.
- Modules call each other only through their public entry. Storage code is private to its module.
- Company names, thresholds, currencies and time zones are settings, not constants in code.
- Never commit generated files, except those the build needs, such as lock files.
- No emoji in code, interface or commits.

### Vet: the rules a machine enforces

[Vet](https://www.npmjs.com/package/@nhatprx/vet) checks every commit through a Git hook, and every pull request through GitHub Actions. It needs Node. In a repo that has `vet.config.json`, run `node vet/check.mjs` before every commit. In a repo without it, keep the same limits by hand and suggest installing it once. Install it only when the owner says yes, after the `AGENTS.md` of the project is in place:

```bash
npx @nhatprx/vet --shared
```

Commit the files it adds. After every fresh clone, turn the hooks on: `git config core.hooksPath .githooks`.

| Vet blocks | Vet only warns about |
| --- | --- |
| Files of 200 lines or more, test files of 400 or more | Files from 175 lines |
| More than 2 statements on one line | Lines over 140 characters |
| `any`, `@ts-ignore`, `@ts-nocheck`, empty `catch`, `debugger`, `.only` in tests | Skipped tests |
| Known kinds of keys and tokens, `.env` files, merge conflict markers | |
| Emoji, junk file names such as `temp` or `-old` | |

- Vet does not measure function length, nesting, architecture or whether the code is right. Lint, tests and the reviewer do.
- Fix a warning too, or say in the report why it stays.
- Never get around it: no `--no-verify`, no looser limits in `vet.config.json`, no lines pressed together. Split the file instead.
- A real false alarm gets `vet-ignore-next-line RULE_ID -- reason` in a comment on the line above. The reviewer checks the reason.

### Rust

- `unsafe` is forbidden. No `unwrap`, `expect`, `panic!`, `todo!`, `dbg!` or `println!` in production code.
- Return errors as `Result` with the module's error type. Never ignore one or turn it into a string midway.
- Use an `enum` for statuses and permissions. Money and IDs have types of their own.
- SQL is checked at compile time (`query!`).
- CPU-heavy work runs in `spawn_blocking`. No mutable globals.

### TypeScript and React

- Strict mode. No `any`, `@ts-ignore`, `@ts-nocheck`, or casts to silence errors. No empty `catch`.
- `useEffect` only connects to things outside React. Never use it to derive data or call the API.
- API types are generated, never written by hand.
- Use the shared components. Never rebuild a button, table, modal or tab in a page.
- Never keep confidential data in the build or `localStorage`.

### Database and outside calls

- Never build SQL by joining strings. No queries inside loops.
- Every list has a limit. Columns used to filter or sort have an index.
- A data change and its audit row share one transaction.
- Never hold a lock or transaction during an outside call.
- Every outside call has a timeout and a limited number of retries.

## 6. Security

- Enforce rights on the server, before reading data. Hiding a button is not access control.
- The server returns only the fields the viewer may see.
- "No permission" and "does not exist" give the same answer.
- Nobody approves their own request.
- Removing a right or locking an account applies at once, to sessions, keys and links too.
- Store only hashes of sessions and passwords. Cookies are `HttpOnly`, `Secure` and `SameSite=Strict`.
- Emailed codes work once, expire, and stop after a few wrong tries. Record the attempt before checking it.
- Sign-in answers and response times are the same whether or not the account exists.
- Check the `Origin` of requests that write. Check the real content of uploads and their unpacked size.
- Never write passwords, keys, sessions or personal data to logs.
- Never commit keys, tokens or `.env` files. Commit only an example without real values.
- Before deleting data: back up first, and let the person type the name of what goes. If the backup fails, do not delete.

## 7. Load and reliability

- Any server can answer any request. No state in process memory.
- Everything has a limit: connections, queues, request size, list length, time. Work beyond capacity gets a quick 503 with `Retry-After`.
- Outside services fail alone. Pages that do not need them keep working.
- Add a cache only after measuring. Never cache permissions longer than one request.
- Check query plans against full-size data.
- A missed target is reported with its figures, never lowered to pass.

## 8. Screens

- Lay out the page for its whole width, at 1440 and at 2000 px. No large unused areas, and no narrow form alone at the left.
- A list whose rows have details has two columns: the list on the left, the chosen record on the right.
- Frames side by side are always equally tall.
- A field is as wide as what goes in it.
- A modal is as big as its content and never scrolls. Split a long form into steps.
- Every table looks and works the same, with paging. Selecting or filtering never moves it.
- Page, filters and the chosen record are kept in the address.
- A form that fails stays open with everything typed. Ask before typed text is lost.
- Status and errors use words and an icon, never color alone.
- Colors, text sizes and corners come from one theme file.
- Empty, loading, error and "off" states are designed too.
- Everything works by keyboard. A button with only an icon has a label.
- People who are not engineers never see raw markup or technical errors.

Before showing a screen: look at it empty, with a lot of data and with very long text. The browser console shows no errors.

## 9. Tests

- List the cases in the plan. Write the tests when the whole feature is finished, not while it is being built.
- Test business logic through the API against a real database, one database per test. Pure calculations get small tests beside the code.
- Check the stored data and audit rows, not only the response.
- Every fixed bug gets a test that fails without the fix.
- Never delete, skip or loosen a test to make it pass.
- Never test against real data. Sample data uses made-up names and `example.com` addresses.

| Group | Cases to cover where they apply |
| --- | --- |
| Use | Correct use, every wrong input, every permission level, every state |
| Concurrency | Two people change the same thing; double click; the same request twice |
| Permission | Right removed midway; another person's ID; session ends while saving |
| Data | Empty, very long, accents, zero, negative, largest value, month and year end, time zones |
| Failure | Database drops midway; outside service slow or down; server killed; disk full |
| Attack | Injection, forged file type, zip bomb, path traversal, brute force, reused codes |
| Release | Old page with new server; migration on full-size data; going back a version |

While writing, only compile. Before a commit, run lint, format check and vet, but not the tests. When the feature is finished, run everything once, and after a fix only what failed.

## 10. Git and releases

- Before starting: `git status`, then `git pull`.
- Never overwrite, revert or commit somebody else's pending changes.
- Commit only what compiles and passes its checks. One task per commit, with one sentence saying what changed, ending with `Agent: AGP` or `Agent: AGS`.
- Stage files by name, never `git add -A`. Never skip hooks with `--no-verify`.
- Unfinished work goes in only when the owner asks. Then the first line says so, and it stays on its own branch.
- **Push only when the owner asks,** and only through the lead. Check the changes for secrets first.
- Give migrations their final number at the merge.
- Before a server update: back up, restore that backup as a trial, and keep the old version ready.
- Remove a worktree only after its work is merged. Never delete one with uncommitted changes.

## 11. Working on one computer

- Memory is the limit. Let only one heavy build or test run go at a time; writing code can go on beside it.
- Trials use ports, databases and sample data of their own, and browsers without a window.
- Stop only what you started, and stop it when the trial ends.

## 12. Only with the owner's yes

Delete real data, change permissions or DNS, change cloud infrastructure, open something to the internet, send mail outside, spend money, push, or release. Approval for one of these is not approval for the next.

Keys and passwords are entered by the owner, never in a chat.

## 13. Talking with the owner

- Short and direct. Point out mistakes and risks, with a suggestion.
- While work runs, write only for a decision, a result to look at, a real fault, or a promised time that slips.
- Give one expected finishing time for all work together.
- Say what is done, what is not, and what was not tested. If a test fails, include the error.
- Apply feedback to every similar place, not only the one pointed out.
- While the owner is away, approved work goes on and open questions wait in the list.
- When the owner says pause, stop at a safe point, record where it stands, and go on only on their word.

## 14. Templates

### Facts of a project, for its own `AGENTS.md`

```
# <Project>
What it is and who uses it:
Language with the owner / of code and interface:
Commands to compile, lint, check with vet, test:
Load target:
Theme file for colors and sizes:
Approved spending:
Never touch or commit:
Differs from the shared rules in:
```

### Plan

```
# <Feature>
Status: draft, approved, in work or done. Written by:
## Goal: what is needed, and what "done" means
## Context: what was found in the code
## Design: data, API answers, permissions, screens
## Risks: data, permissions, load, and how each is prevented
## Test cases: numbered
## Work: number, task, level (AGP or AGS), files, depends on
## Questions and answers
```

### Task for an AGS

```
# Task <number>: <name>
Status: ready, in progress, blocked, review, returned or merged. Branch:
## To do: the exact result wanted
## Read first: files, with the example to follow
## Files to change: nothing outside this list
## Cases to handle: numbers from the plan
## Not part of this task
## Understanding: written by the AGS before coding
## Questions and answers
## Result: commit, checks and their output, what could not be tested
## Review: accepted, or returned with reasons
```

### Brief that starts an AGS

```
You are AGS. Read the rules of the repo and <task file>, and do that task only.
Work in a worktree: <command>. When done, run compile, lint and vet, commit, fill in "Result" and set the status to review.
Write "Understanding" before any code. If anything is unclear, write it under Questions, set the status to blocked and stop.
```
