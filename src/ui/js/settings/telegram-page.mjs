// Settings, Telegram: keeps the page up to date and does what its buttons and switches say.

import { $, esc } from '../base/dom.mjs';
import { state } from '../base/pool-state.mjs';
import { uiConfirm } from '../base/question-dialog.mjs';
import { api } from '../base/server-api.mjs';
import { copy, toast } from '../base/toast.mjs';
import { telegramHtml } from './telegram-view.mjs';

const box = $('#tgBox');
let telegram = null, timer = null, drawn = '';

export function openTelegram() {
  drawn = '';
  load();
}
async function load() {
  clearTimeout(timer);
  try {
    telegram = await api('/api/telegram');
    draw();
  } catch (e) {
    if (!telegram) box.innerHTML = `<div class="callout warn">${esc(e.message)}</div>`;
  }
  const shown = $('#settingsModal').classList.contains('on') && !box.hidden;
  if (shown) timer = setTimeout(load, telegram?.link ? 1500 : 4000);
}
function draw() {
  const key = JSON.stringify([telegram, state?.up, Math.floor(Date.now() / 60000)]);
  const typingToken = !telegram.bot && !telegram.error && $('#tgToken')?.value;
  if (key === drawn || typingToken) return;
  drawn = key;
  box.innerHTML = telegramHtml(telegram);
}
function redraw() {
  drawn = '';
  draw();
}

async function act(action, body = {}) {
  try {
    telegram = await api(`/api/telegram/${action}`, body);
    if (action === 'test') toast('Test message sent');
  } catch (e) {
    toast(e.message);
  }
  redraw();
  load();
}
async function connect(button) {
  const token = $('#tgToken').value;
  button.disabled = true;
  button.textContent = 'Checking…';
  try {
    telegram = await api('/api/telegram/connect', { token });
    redraw();
    load();
  } catch (e) {
    toast(e.message);
    button.disabled = false;
    button.textContent = 'Connect';
  }
}
const DISCONNECT = {
  title: 'Disconnect Telegram?',
  message: 'Answers stop arriving and the bot token is deleted from this computer. '
    + 'The bot itself stays; delete it with @BotFather.',
  ok: 'Disconnect',
  danger: true,
};
async function disconnect() {
  if (telegram.linked && !(await uiConfirm(DISCONNECT))) return;
  act('disconnect');
}
const BUTTONS = {
  open: () => window.open(telegram.link, '_blank', 'noopener'),
  copy: () => copy(telegram.link),
  connect,
  disconnect,
  test: () => act('test'),
};

const IN_EDITOR = ' and sets claudeCode.claudeProcessWrapper in the editors connected to it, so that messages reach the '
  + 'chat that is open there. Copies are kept, and both are removed when you turn this off. While that setting is in '
  + 'place, the extension does not let you delete sessions from its list, let Claude read your terminal output, '
  + 'or dictate to it. ';
const NOT_IN_EDITOR = '. A copy is kept, and they are removed when you turn this off. On this computer a chat that is '
  + 'open in an editor has to be closed before a message can go into it. ';
// Asked before these are turned on.
const ASK = {
  prompts: {
    title: 'Answer prompts from Telegram?',
    message: () => 'When a followed Claude Code chat asks for permission or asks you a question, it is sent to Telegram and '
      + 'your answer there counts. Agent Pool adds a hook to ~/.claude/settings.json (a copy is kept) and removes it when '
      + 'you turn this off. Whoever controls your Telegram account can then allow commands on this computer.',
    ok: 'Turn on',
  },
  control: {
    title: 'Send messages to agents?',
    message: () => 'What you write in Telegram is run by Claude Code on this computer, in the chat you picked. What your own '
      + 'rules do not already allow is asked for in Telegram first. Agent Pool adds hooks to ~/.claude/settings.json'
      // What is disclosed is what Agent Pool will do: on Windows whether it works is only known from the trial
      // run afterwards, and saying nothing of the editors until then would hide the change to their settings.
      + (telegram.setsEditors ? IN_EDITOR : NOT_IN_EDITOR)
      + 'Whoever controls your Telegram account can do the same.',
    ok: 'Turn on',
  },
};
async function setOption(name, on) {
  const ask = ASK[name];
  if (on && ask && !(await uiConfirm({ ...ask, message: ask.message() }))) return redraw();
  act('options', { [name]: on });
}

box.addEventListener('click', e => {
  const b = e.target.closest('[data-tg]');
  if (b) BUTTONS[b.dataset.tg](b);
});
box.addEventListener('change', e => {
  const on = e.target.checked, { tgo: option, tgf: chat } = e.target.dataset;
  if (option) setOption(option, on);
  else if (e.target.matches('[data-tgsend]')) act('follow', { send: on });
  else if (e.target.matches('[data-tgall]')) act('follow', { all: on });
  else if (chat) act('follow', { id: chat, on });
});
box.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'tgToken') $('[data-tg=connect]').click(); });
