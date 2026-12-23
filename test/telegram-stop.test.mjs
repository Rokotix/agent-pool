// /stop in Telegram: stops the agent of the chat that is open there.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHAT, agent, clear, fake, find, openChat, say, seconds, tg, until, write,
} from './support/telegram-window.mjs';

test('/stop: stops the open chat, and says so when there is nothing to stop', async () => {
  await say('/stop', /Writing to agents is off/);
  await tg.setOptions({ control: true });
  await say('/stop', /Open a chat first/);
  await openChat();
  assert.deepEqual(agent.cancelled, []);
  await say('/stop', /Nothing seems to be running/);
  agent.turns = [{ user: 'Do it', at: Date.now() }];
  await say('/stop', /Stopping/);
  assert.deepEqual(agent.cancelled, [CHAT.id, CHAT.id]);
  agent.open = false;
  await say('/stop', /cannot reach it, such as in a terminal/);
  agent.cancelled.pop();
  write('/stop', { date: seconds() - 600 });
  await until('the refusal', () => find(/nothing was stopped/));
  assert.equal(agent.cancelled.length, 2);
  await say('/off', /To stop the sounds/);
  assert(fake.calls.find(c => c.method === 'setMyCommands').b.commands.some(c => c.command === 'stop'));
  assert.match((await clear()).text, /still at work: \/stop stops it/);
  agent.turns = [{ user: 'Do it', answer: 'Done', at: Date.now() }];
  await clear(/go on as before\.$/);
});

test('/stop stops also when the chat cannot be read', async () => {
  await openChat();
  agent.talk = async () => { throw new Error('ENOENT'); };
  await say('/stop', /stopped now/);
  assert.deepEqual(agent.cancelled, [CHAT.id]);
});

test('an agent that has ended is not called at work', async () => {
  await openChat();
  agent.open = false;
  tg.fromHere(CHAT.id, 'Do it');
  tg.runEnded(CHAT.id);
  await say('/stop', /Nothing is running/);
  await tg.setFollow({ id: CHAT.id, on: false });
  tg.said(CHAT, { text: 'typed on the computer', at: Date.now() });
  tg.answer(CHAT, { text: 'Done', at: Date.now() });
  await say('/stop', /Nothing is running/);
  assert.doesNotMatch((await clear()).text, /at work/);
});

test('what waited for a stopped agent is dropped, and that is said', async () => {
  await openChat();
  agent.waiting = ['one', 'two'];
  tg.fromHere(CHAT.id, 'Do it');
  await say('/stop', /Stopping… 2 messages that were waiting were not sent\./);
  agent.waiting = ['one'];
  await say('/stop', /Stopping… 1 message that was waiting was not sent\./);
});
