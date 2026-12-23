# Split the page into files

Status: in review. Written by: AGP

## Goal: what is needed, and what "done" means

`src/ui/index.html` (2175 lines of styles, markup and script) becomes a small page with CSS files and plain
browser modules. Done means:

- every file is under 200 lines and has one job; colours, text sizes and corners are named in `css/theme.css`;
- the page looks and behaves as before: same elements, same computed styles, same requests;
- no framework, bundler or new dependency;
- `GET /` still contains `const TOKEN = '...'`, which tests and scripts read.

## Context: what was found in the code

- The styles were two layers: a first design, and the Rokotix design system written over it. Half of the
  first layer is overridden, so the final colours and corners could not be read from one place.
- The script is one scope. `state` (the last overview) is read everywhere and replaced every five seconds by
  `loadOverview`, which then calls every view. Views call `loadOverview` back: a cycle once they are files.
- The server puts the token into the page by replacing `__UI_TOKEN__`. All answers carry `no-store`.
- Electron loads the page from the local server (`win.loadURL(serverUrl)`), never from disk. The app is not
  packed into an asar archive.

## Design: data, API answers, permissions, screens

**Files.** Under `src/ui/`:

| Folder | Job |
| --- | --- |
| `index.html` | Head, token, and the list of markup parts |
| `html/` | Markup, one part per page, dialog or settings section |
| `css/` | `theme.css` names colours, sizes and corners. The rest: one file per kind of component or page |
| `js/base/` | What every view uses: elements, requests, dialogs, text formats, the shared state |
| `js/overview/`, `js/accounts/`, `js/settings/` | The views, one folder per page |
| `js/main.mjs` | The only file that knows all views: connects them and starts the page |

**Shared state without cycles.** Imports go one way: `main` > views > `base`. `base/pool-state.mjs` exports
`state` as a live binding, so readers always see the newest overview, and only that module replaces it.
Views never import the module that calls them: `main.mjs` registers them with `onOverview(draw)`, in the order
the old function called them. `accounts/chosen-account.mjs` does the same for the account list and the
details, which redraw each other.

**Token.** `index.html` keeps `const TOKEN = '__UI_TOKEN__'` in a small classic script. Only
`base/server-api.mjs` reads it. It is never in a URL of a static file, and no static file contains it.

**Serving.** `src/server/ui-files.mjs` answers for the page, its files, the fonts and the logo. At start it lists
`css/*.css` and `js/**/*.mjs` once and answers only for these exact paths, so there is no path to resolve and none
to escape through. Links are not listed. The markup parts are put into the page on the server and are not
reachable alone. The check of `Host` runs before it, as now; everything else still needs the token.

**Caching.** `no-store` for the page and its files, so an old script never meets a new page. Everything comes from
the same computer, so nothing is gained by keeping it. Fonts keep their day.

**First paint.** The script used to run while the page was read. The module carries `blocking="render"`, so the page is
not shown half filled.

## Risks: data, permissions, load, and how each is prevented

| Risk | Prevention |
| --- | --- |
| The order of rules decides which one wins, and it changes when they move | Compare the computed style of every element, before and after, also with hover, focus and disabled forced on |
| A handler is lost in the move | Run the same clicks on the old and the new page and compare the requests and the resulting page |
| Path traversal, or a file of the server that becomes readable | Exact list instead of a resolved path; cases 3 and 4 |
| Files missing in the packaged app | `electron-builder.config.cjs` takes `src/**` and leaves out only `*.md` |
| Another branch changes the old `index.html` at the same time | Its change has to be moved by hand to the new file; reported to the lead |

## Test cases: numbered

1. `node --check` passes on every module, and every import names something that is exported. No import cycle.
2. `GET /` holds the token and all markup parts, and no part marker is left.
3. Every CSS file and module answers 200 with its content type, `nosniff` and `no-store`. A wrong `Host` gets 403.
4. `/js/../../server/server.mjs`, the same encoded, `/html/...`, folders and unknown names get 404. The API without the
   token still gets 401.
5. Old and new page have the same elements, and the same computed styles in every page, settings section and dialog,
   at 1440 and 480 px, also with hover, focus, active and disabled forced on.
6. The same clicks give the same requests and the same page: account actions, order, routes, rules, rotation, IDE,
   remote access, Telegram, adding an account, proxy, updates of the desktop app.
7. Screenshots in demo mode of every page, section and dialog. No console errors.
8. `node scripts/smoke.mjs` passes.

## Work: number, task, level (AGP or AGS), files, depends on

1. Server: `src/server/ui-files.mjs` and the lines of `server.mjs` that served the page. AGP.
2. Markup, styles and modules in `src/ui/`. AGP, after 1.
3. Checks above. Cases 1 to 4 stay as `test/ui-files.test.mjs`; 5 to 7 were a one-time comparison with the old page. AGP, after 2.

## Questions and answers

Were three screenshots at 480 px different? Yes, by one colour level of 255 at the edge of the output dialog, with equal
computed styles: drawing noise, not a change.
