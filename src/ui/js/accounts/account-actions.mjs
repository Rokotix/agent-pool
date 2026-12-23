// What the switches and buttons on the page of one account do.

import { $ } from '../base/dom.mjs';
import { state } from '../base/pool-state.mjs';
import { uiConfirm, uiPrompt } from '../base/question-dialog.mjs';
import { run } from '../base/run-command.mjs';
import { localDay } from '../base/text-format.mjs';
import { closeDetails } from './account-details.mjs';
import { moveAccount } from './account-order.mjs';
import { choose, selectedAccount } from './chosen-account.mjs';

function moveBy(name, step) {
  const i = state.accounts.findIndex(a => a.name === name);
  moveAccount(i, i + step);
}
async function release({ name }) {
  const message = `Unpin every conversation held by "${name}". They move to other accounts on their next request.`;
  if (await uiConfirm({ title: 'Release conversations', message, ok: 'Release' })) run(['release', name]);
}
async function remove({ name }) {
  const message = `"${name}" will be deleted from Agent Pool, with its token. This cannot be undone.`;
  if (!(await uiConfirm({ title: 'Remove account', message, ok: 'Remove', danger: true }))) return;
  closeDetails();
  run(['remove', name]);
}
async function rename({ name }) {
  const validate = v => {
    if (!v) return 'Enter a name';
    return v === name ? 'This is the current name' : null;
  };
  const input = { value: name, validate };
  const v = await uiPrompt({ title: 'Rename account', message: `New name for "${name}".`, ok: 'Rename', input });
  if (!v || v === name) return;
  choose(v);
  run(['rename', name, v]);
}
async function setEnd({ name, endsAt }) {
  const isDay = v => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v));
  const input = {
    value: localDay(endsAt) || '',
    placeholder: 'YYYY-MM-DD',
    validate: v => (isDay(v) ? null : 'Use the form YYYY-MM-DD, e.g. 2027-01-31'),
  };
  const message = 'The day this account stops being usable. After it, rotation skips the account.';
  const v = await uiPrompt({ title: 'End date', message, input });
  if (v) run(['ends', name, v]);
}
async function setProxy({ name }) {
  const isProxy = v => /^(https?|socks5h?|socks4a?):\/\/\S+$/i.test(v);
  const input = {
    value: '',
    placeholder: 'socks5h://user:pass@host:1080',
    validate: v => (isProxy(v) ? null : 'Use a URL like socks5h://host:1080 or http://host:8080'),
  };
  const v = await uiPrompt({ title: 'Own proxy', message: 'Send this account\'s requests through a proxy of its own.', input });
  if (v) run(['routing', name, v]);
}
async function clearProxy({ name }) {
  const message = `"${name}" will send its requests directly again.`;
  if (await uiConfirm({ title: 'Remove own proxy', message, ok: 'Remove proxy' })) run(['routing', name, 'none']);
}

const ACTIONS = {
  'move-up': a => moveBy(a.name, -1),
  'move-down': a => moveBy(a.name, 1),
  switch: a => run(['switch', a.name]),
  relogin: a => {
    closeDetails();
    run(['login', '--oauth', '--name', a.name]);
  },
  release,
  remove,
  rename,
  ends: setEnd,
  'ends-clear': a => run(['ends', a.name, '--clear']),
  routing: setProxy,
  'routing-check': a => run(['routing', a.name, '--check']),
  'routing-clear': clearProxy,
};

$('#detail').addEventListener('click', e => {
  const b = e.target.closest('button[data-a]'), a = selectedAccount();
  if (b && a) ACTIONS[b.dataset.a](a);
});
$('#detail').addEventListener('change', e => {
  const a = selectedAccount(), on = e.target.checked;
  if (!a) return;
  if (e.target.dataset.d === 'enabled') run([on ? 'enable' : 'disable', a.name]);
  if (e.target.dataset.d === 'cordon') run([on ? 'cordon' : 'uncordon', a.name]);
});
