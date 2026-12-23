// /clear in Telegram with a long plan, twice at once, and several times in a row.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHAT, agent, clear, fake, find, openChat, refuse, say, seconds, shown, sleep, tap, tg, until, write,
} from './support/telegram-window.mjs';

test('a second /clear while the first one ends is not lost', async () => {
  await openChat();
  let answer;
  agent.talk = () => new Promise(r => { answer = r; });
  write('/clear');
  await until('the look at the chat', () => answer);
  const second = write('/clear');
  await sleep(200);
  agent.talk = null;
  answer({ turns: [], steps: [] });
  await until('the note', () => find(/was emptied/));
  await sleep(200);
  assert(!fake.messages.has(second));
  assert.equal(shown().length, 1);
});

const PLAN = { tool: 'ExitPlanMode', input: { plan: 'A step of the plan.\n'.repeat(1200) } };
const parts = () => shown().filter(m => /A step/.test(m.text)).length;
async function askPlan() {
  tg.ask(CHAT, PLAN);
  await until('the plan', () => find(/plan above/) && parts() === 7);
}

test('429 between the parts of a plan, and at its question: it goes on from there', async () => {
  await askPlan();
  let sends = 0;
  fake.trouble = m => {
    if (m !== 'sendMessage') return null;
    return [3, 6, 10, 11].includes(++sends) ? refuse(429, 'Too Many Requests: retry after 1', { retry_after: 1 }) : null;
  };
  await clear(/was emptied/);
  assert.equal(parts(), 7);
  assert.equal(shown().filter(m => /plan above/.test(m.text)).length, 1);
});

test('a limit of 5 messages in 3 seconds: a long plan comes through, once', async () => {
  await askPlan();
  let since = 0, sends = 0;
  fake.trouble = m => {
    if (m !== 'sendMessage') return null;
    if (Date.now() - since > 3000) { since = Date.now(); sends = 0; }
    return ++sends > 5 ? refuse(429, 'Too Many Requests: retry after 3', { retry_after: 3 }) : null;
  };
  await clear(/was emptied/);
  assert.equal(parts(), 7);
});

test('messages that are deleted are not edited later', async () => {
  const asked = tg.ask(CHAT, { tool: 'Bash', input: { command: 'ls', description: 'List files' } });
  await until('the request', () => find(/List files/));
  for (let i = 0; i < 3; i++) await say('/clear', /was emptied/);
  const m = find(/List files/), from = fake.calls.length;
  tap(m.id, m.markup.inline_keyboard[0][0].callback_data);
  await asked;
  await sleep(200);
  assert.deepEqual(fake.calls.slice(from).filter(c => c.method === 'editMessageText').map(c => c.b.message_id), [m.id]);
});
