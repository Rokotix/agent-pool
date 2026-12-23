// Which account is chosen, and redrawing the views that show accounts: the list and the details.
// Those two change each other, so neither imports the other: js/main.mjs adds both here.

import { state } from '../base/pool-state.mjs';

const KEY = 'ap.selected';

export let selected = localStorage.getItem(KEY) || null;
// Views put this in what they compare, so raising it makes them draw again even if nothing else changed.
export let drawRound = 0;

export const selectedAccount = () => state?.accounts.find(a => a.name === selected) || null;
export function choose(name) {
  selected = name;
  localStorage.setItem(KEY, name);
}
// Falls back to an account that exists, without remembering it for the next start.
export function chooseExisting() {
  if (selectedAccount()) return;
  const list = state.accounts;
  selected = list.find(a => a.live?.active)?.name || list[0]?.name || null;
}

const views = [];
export const onAccounts = draw => views.push(draw);
export function drawAccounts() {
  for (const draw of views) draw();
}
export const forgetDrawn = () => { drawRound += 1; };
