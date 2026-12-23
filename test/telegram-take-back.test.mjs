// /stop while messages wait in the program between the editor and Claude Code: they are taken back and counted. In the
// whole app with a fake Claude Code.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { app } from './support/telegram-app.mjs';
import { fakeTelegram, sleep, stopAll } from './support/telegram-rig.mjs';

const skip = process.platform === 'win32' && 'chats in an editor cannot be written to on Windows';
const FIRST_LINE = '{"type":"control_request","request_id":"init","request":{"subtype":"initialize"}}\n';
after(stopAll);
async function setUp() {
  const tg = await fakeTelegram();
  return { tg, ...await app(tg) };
}
const got = runs => runs().map(r => r.got || r.start).filter(Boolean);

test('/stop takes back what went to the editor as one, and counts each message', { skip }, async () => {
  const { tg, runs, open } = await setUp();
  tg.say('LONG one');
  await tg.wait(/Working on it/);
  tg.say('two');
  await tg.wait(/still working/);
  tg.say('three');
  await sleep(500);
  assert.equal(tg.all(/still working/).length, 2);
  const tab = open();                       // it says nothing yet, so the program holds back what comes
  await tg.wait(/ANSWER to LONG one/, 15_000);
  await sleep(1500);
  tg.say('/stop');
  await tg.wait(/2 messages that were waiting were not sent\./);
  tab.stdin.write(FIRST_LINE);
  await sleep(1500);
  assert.deepEqual(got(runs), ['LONG one']);
  assert.equal(tg.all(/Not sent/).length, 0, 'told once');
});

test('/stop does not wait for a program that hangs, and what became of the message is told later', { skip }, async () => {
  const { tg, runs, open } = await setUp();
  const tab = open();
  await sleep(1500);
  tab.kill('SIGSTOP');
  tg.say('held back');
  await sleep(500);
  tg.say('/stop');
  const answer = await tg.wait(/Stopping…|Nothing/, 5000);
  assert.doesNotMatch(answer.text, /not sent/);
  tab.kill('SIGCONT');
  await tg.wait(/Not sent: it was stopped before the agent had it\./);
  tab.stdin.write(FIRST_LINE);
  await sleep(1000);
  assert.deepEqual(got(runs), []);
});

test('/stop counts nothing that Claude Code has already', { skip }, async () => {
  const { tg, runs, editor } = await setUp();
  await editor();
  tg.say('HANG one');
  await tg.wait(/Working on it/);
  tg.say('/stop');
  const answer = await tg.wait(/Stopping…/);
  assert.doesNotMatch(answer.text, /not sent/);
  assert.deepEqual(got(runs), ['HANG one']);
});
