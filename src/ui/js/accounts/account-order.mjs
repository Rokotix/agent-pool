// Order = priority: the card at the top is used first. Drag a card, or move it by one from its details;
// the new order is saved for all.

import { $, $$ } from '../base/dom.mjs';
import { loadOverview, state } from '../base/pool-state.mjs';
import { api } from '../base/server-api.mjs';
import { toast } from '../base/toast.mjs';
import { drawAccounts, forgetDrawn } from './chosen-account.mjs';

let dragFrom = null;
export const isDragging = () => dragFrom != null;

function saveOrder(list) {
  state.accounts = list.map((a, i) => ({ ...a, priority: i }));
  forgetDrawn();
  drawAccounts();
  api('/api/accounts/order', { accounts: list.map(a => ({ index: a.index, name: a.name })) })
    .catch(e => toast(e.message)).finally(loadOverview);
}
export function moveAccount(from, to) {
  const list = state.accounts.slice();
  if (from === to || to < 0 || to >= list.length) return;
  const [moved] = list.splice(from, 1);
  list.splice(to, 0, moved);
  saveOrder(list);
}

const list = $('#acctList');
const card = e => e.target.closest('.acct');
function clearDrop() {
  for (const el of $$('#acctList .drop-before, #acctList .drop-after')) el.classList.remove('drop-before', 'drop-after');
}
// Ends a drag that changes nothing.
function putBack() {
  forgetDrawn();
  drawAccounts();
}

list.addEventListener('dragstart', e => {
  const b = card(e);
  if (!b) return;
  dragFrom = Number(b.dataset.i);
  b.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', b.dataset.i);
});
list.addEventListener('dragover', e => {
  const b = card(e);
  if (!isDragging() || !b) return;
  e.preventDefault();
  const r = b.getBoundingClientRect(), after = e.clientY > r.top + r.height / 2;
  clearDrop();
  if (Number(b.dataset.i) !== dragFrom) b.classList.add(after ? 'drop-after' : 'drop-before');
});
list.addEventListener('drop', e => {
  if (!isDragging()) return;
  e.preventDefault();
  const b = card(e), from = dragFrom;
  const after = !!b?.classList.contains('drop-after'), onCard = after || !!b?.classList.contains('drop-before');
  clearDrop();
  dragFrom = null;
  if (!onCard) return putBack();
  let to = Number(b.dataset.i) + (after ? 1 : 0);
  if (to > from) to -= 1;
  if (to === from) return putBack();
  moveAccount(from, to);
});
list.addEventListener('dragend', () => {
  clearDrop();
  if (!isDragging()) return;
  dragFrom = null;
  putBack();
});
