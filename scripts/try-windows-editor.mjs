// Tries on Windows what the tests do not: a message from Telegram into the chat that is open in the editor, through the
// launcher that the app put in place and set in the editor's settings. The extension, Claude Code and Telegram are
// stand-ins, all in a throwaway folder. Needs build/windows/ (npm run build:windows).
//   node scripts/try-windows-editor.mjs

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { app } from '../test/support/telegram-app.mjs';
import { fakeTelegram, until } from '../test/support/telegram-rig.mjs';

const alive = pid => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;       // gone
  }
};
const childrenOf = pid => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${pid}").ProcessId`], { encoding: 'utf8' })
  .split(/\s+/).filter(Boolean).map(Number);

/** The app connected to an editor. `set` reads the program that the editor's settings name. */
async function connect({ at, api }) {
  const file = at('appdata/Code/User/settings.json');
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(at('home/.vscode/extensions/anthropic.claude-code-2.1.355'), { recursive: true });
  writeFileSync(file, '{\n  "editor.tabSize": 2\n}\n');
  const answer = await api('/api/ide/connect', { id: 'vscode' });
  const set = () => JSON.parse(readFileSync(file, 'utf8'))['claudeCode.claudeProcessWrapper'];
  await until('the setting', set, 20_000, () => JSON.stringify(answer));
  assert.equal(set(), at('data/claude-in-editor.exe'));
  assert.equal((await api('/api/telegram')).reachesEditors, true);
  return set;
}

async function trial() {
  const tg = await fakeTelegram(), world = await app(tg, { from: 'claude-vscode' }), { api, runs } = world;
  const told = () => JSON.stringify([runs(), tg.sent.map(m => m.text)]);
  const got = text => until(text, () => runs().find(r => r.got === text), 20_000, told);
  const set = await connect(world);
  console.log('ok  the launcher runs and is set in the editor');

  const { child, type } = await world.editor();
  tg.say('one from the phone');
  const { pid } = await got('one from the phone');
  await tg.wait(/ANSWER to one from the phone/);
  console.log('ok  a message reaches the open chat, and its answer Telegram');

  await world.restart(async () => {
    type('typed while the app is closed');
    await got('typed while the app is closed');
    const other = await world.editor();
    other.type('opened while the app is closed');
    await got('opened while the app is closed');
    other.child.kill('SIGKILL');
  });
  console.log('ok  with the app closed the chat goes on, and another one starts');

  await until('the app', () => api('/api/telegram').then(t => t.linked, () => false), 30_000);
  await new Promise(r => setTimeout(r, 8000));      // the program in the editor looks for the app every 3 s
  tg.say('two from the phone');
  assert.equal((await got('two from the phone')).pid, pid);
  console.log('ok  the app started again finds the chat');

  const between = childrenOf(child.pid);
  assert.equal(between.length, 1);
  child.kill('SIGKILL');
  await until('all of it ends', () => ![child.pid, ...between, pid].some(alive), 5000);
  console.log('ok  killing the launcher leaves nothing behind');

  await api('/api/telegram/options', { control: false });
  await until('the setting is taken out', () => set() === undefined);
  console.log('ok  turned off, the setting is gone');
}

if (process.platform !== 'win32') {
  console.error('This is for Windows.');
  process.exit(1);
}
try {
  await trial();
  process.exit(0);
} catch (e) {
  console.error(e);
  process.exit(1);
}
