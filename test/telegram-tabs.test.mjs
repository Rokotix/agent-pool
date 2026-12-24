// Chats that are open in the editor when Telegram is linked, and what a linked bot may do from the start.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { app } from './support/telegram-app.mjs';
import { fakeTelegram, fromApp, SESSION, sleep, start, stopAll, until } from './support/telegram-rig.mjs';

const WIN = { skip: process.platform === 'win32' && 'a link to Node stands in for Claude Code' };
let tg, a;
before(async () => {
  tg = await fakeTelegram();
  a = await app(tg, { from: 'claude-vscode' });
});
after(stopAll);
/** A chat open in a process that messages cannot get into, listed as Claude Code lists it. */
function oldTab() {
  const named = a.at('claude-code'), fake = fileURLToPath(new URL('support/fake-claude.mjs', import.meta.url));
  if (!existsSync(named)) symlinkSync(process.execPath, named);      // the name of a process is what it was started as
  const child = start(named, [fake, '--input-format', 'stream-json'], { stdio: ['pipe', 'ignore', 'inherit'], env: {
    ...process.env, FAKE_LOG: a.at('tab.log'), FAKE_TRANSCRIPT: a.at('tab.jsonl') } });
  const file = a.at(`claude/sessions/${child.pid}.json`);
  mkdirSync(a.at('claude/sessions'), { recursive: true });
  writeFileSync(file, JSON.stringify({ pid: child.pid, sessionId: SESSION, status: 'idle' }));
  function close() {
    child.kill('SIGKILL');
    rmSync(file);
  }
  return { child, close };
}

test('a linked bot answers prompts and writes to agents without being asked, and its hooks are in place', async () => {
  const { prompts, control } = await a.api('/api/telegram');
  assert.deepEqual([prompts, control], [true, true]);
  assert.match(readFileSync(a.at('claude/settings.json'), 'utf8'), /PermissionRequest/);
});

test('a chat that was open before: the message is kept, nothing is asked, and it goes in once the chat is opened again', WIN, async () => {
  const tab = oldTab();
  tg.say('first');
  await tg.wait(/Kept for now\. .*Reload Window/s);
  await sleep(2500);
  assert.equal(a.runs().length, 0, 'nothing ran beside the open chat');
  assert.equal(tab.child.exitCode ?? tab.child.signalCode, null, 'and it was not ended');
  tab.close();
  await a.editor();
  await until('the message', () => a.runs().some(r => r.got === 'first'), 20_000);
  assert.equal(tg.all(/close it there|Close it there|cannot tell whether/).length, 0);
  assert.equal(a.runs().filter(r => r.got === 'first' || r.start === 'first').length, 1, 'once');
});

test('without a report, the list of Claude Code tells that a chat is open nowhere', WIN, async () => {
  const dir = a.at('look');
  mkdirSync(`${dir}/sessions`, { recursive: true });
  const { createOpenChats } = await fromApp('open-chats.mjs'), { unlisted } = await fromApp('open-sessions.mjs');
  const known = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = dir;
  try {
    const chats = createOpenChats({ dataDir: dir }), others = await unlisted([]);
    for (const pid of others) writeFileSync(`${dir}/sessions/${pid}.json`, JSON.stringify({ pid, sessionId: 'another' }));
    assert.equal(await chats.state(SESSION), 'closed');
    rmSync(`${dir}/sessions`, { recursive: true });
    assert.equal(await chats.state(SESSION), 'unknown', 'a version without the list');
  } finally {
    if (known === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = known;
  }
});
