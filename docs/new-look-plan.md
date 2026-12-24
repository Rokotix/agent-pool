# The look of ops in Agent Pool
Status: in work. Written by: AGP. Branch `feat/new-look`. Deleted with the last commit.

## Goal
The page of Agent Pool follows the design system of ops (`rokotix-ops/ops-fe-look/src/ui`): a light and a dark theme, neutral greys,
a black or white main button, colour only for a status, round corners, thin lines, Questrial.
Behaviour, texts, addresses, ids and the layout rules stay.

Done means:
1. `src/ui/css/theme.css` is the only file with colour codes, text sizes and corners, and every token in it is used.
2. Theme System, Light or Dark in Settings: remembered, right from the first paint, follows the system live, works with storage blocked.
   The window of the desktop app (title bar, background, its dialogs) follows the same choice.
3. Every component has the look of ops, checked at 480 x 860 (the size of the app's window), 1440 and 2000 px, in both themes.
4. Text 4.5:1 and marks 3:1 in both themes, computed. No status by colour alone. Reduced motion and focus are respected.
5. No old token, font, style or comment is left. IBM Plex is no longer a dependency.

## Context
- Fonts come from `node_modules` through a fixed list in `src/server/ui-files.mjs`. Questrial has a Vietnamese and a Latin Extended file,
  ops loads both; Agent Pool hands out only the Latin one so far. What Questrial lacks falls back to the font of the system.
- The page has no Content-Security-Policy, but one could be added: no new script inside the page. The theme before the first paint is
  a file of its own, as in ops.
- Electron paints the window background and the title bar (`src/desktop/main.cjs`), with a colour of its own until now.
- Not changed here: `ide*.mjs`, `editor*.mjs`, `ide-list.mjs`, `settings-connect.html` (another task), `engine/`.

## Risks
- Styles are shared with markup of the other task: its class names stay.
- Storage blocked: `localStorage` throws, and the page would not start. Reads and writes go through one guarded module.
- The bridge of the desktop app: only the page may call it, and only the three known values are taken.

## Test cases
1. Stored light and dark win over the system, before the first paint. 2. Nothing or a bad value stored: the system's.
3. Storage blocked: the system's, a choice lasts until the page closes. 4. The system changes while the page is open, with and
without a choice. 5. A choice in another tab. 6. Back to System removes the stored value. 7. The three buttons say which is chosen.
8. No colour code outside `theme.css`; the window colours of Electron equal it. 9. Every token used exists and the other way round.
10. Contrast of every pair in use. 11. The desktop bridge refuses other senders and other values.
12. All fonts of `theme.css` are handed out, and Vietnamese is covered.

## Work
One task (AGP): tokens and fonts, theme choice, desktop window, every style file, tests, pictures of every page, README picture.
