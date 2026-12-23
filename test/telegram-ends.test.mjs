// What becomes of messages from Telegram when something ends before they were read or answered: the app, a run in the
// background, the chat in the editor, or the right to write. In the whole app with a fake Claude Code.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync, symlinkSync } from 'node:fs';
import { after, test } from 'node:test';
import { app } from './support/telegram-app.mjs';
import { fakeTelegram, SESSION, sleep, start, stopAll } from './support/telegram-rig.mjs';

const skip = process.platform === 'win32' && 'chats in an editor cannot be written to on Windows';
after(stopAll);
async function setUp(options) {
  const tg = await fakeTelegram();
  return { tg, ...await app(tg, options) };
}
const got = runs => runs().map(r => r.got || r.start).filter(Boolean);
/** Whether what the agent asks is left to the computer: it goes to Telegram only while an answer is waited for. */
const leftToComputer = async ask => await Promise.race([ask('a question'), sleep(2000).then(() => 'asked')]) === '';

test('a terminal is not closed when its agent went to work after the question', { skip }, async () => {
  const { tg, at, talk } = await setUp({ from: 'cli' });
  mkdirSync(at('terminal'));
  symlinkSync(process.execPath, at('terminal/claude'));
  const terminal = start(at('terminal/claude'), ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  const { port, secret } = JSON.parse(readFileSync(at('data/telegram-hook.json'), 'utf8'));
  await fetch(`http://127.0.0.1:${port}/hooks/agent-pool-open`, {
    method: 'POST', headers: { authorization: `Bearer ${secret}`, 'x-pid': String(terminal.pid) },
    body: JSON.stringify({ session_id: SESSION }),
  });
  tg.say('from the phone');
  const question = await tg.wait(/Close it there and send/);
  talk.user('a long job', 'cli');
  tg.press(tg.button(question, /Close it/));
  await tg.wait(/Not sent: the agent is at work in this chat on the computer/);
  assert.equal(terminal.signalCode, null);
});
