// /clear in Telegram, against a fake Bot API that refuses old messages the way the real one does.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, beforeEach, test } from 'node:test';

const TOKEN = `123456789:${'A'.repeat(35)}`, USER = 42, DAY = 86400;
const CHAT = { id: '11111111-1111-4111-8111-111111111111', agent: 'Claude', project: 'shop', title: 'Fix login', where: 'IDE' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const seconds = () => Math.floor(Date.now() / 1000);
async function until(what, fn, ms = 12_000) {
  for (const t = Date.now(); Date.now() - t < ms; await sleep(20)) {
    const v = await fn();
    if (v) return v;
  }
  throw new Error(`timeout: ${what}`);
}

// ── the fake ──
let fake, tg, dir, toAgent, agent;
const fresh = () => ({ messages: new Map(), last: 0, updates: [], update: 1, calls: [], trouble: () => null });
const add = (text, extra = {}) => {
  const id = ++fake.last;
  fake.messages.set(id, { id, text, date: seconds(), ...extra });
  return id;
};
const refuse = (code, description, parameters) => ({ ok: false, error_code: code, description, parameters });
const METHODS = {
  getMe: () => ({ username: 'pool_bot' }),
  getMyName: () => ({ name: 'Pool' }),
  getWebhookInfo: () => ({ url: '' }),
  // Kept until the next offset confirms them, as Telegram does.
  async getUpdates({ offset = 0 }) {
    const f = fake;
    f.updates = f.updates.filter(u => u.update_id >= offset);
    for (let i = 0; i < 20 && !f.updates.length; i++) await sleep(10);
    return f.updates;
  },
  sendMessage: b => ({ message_id: add(b.text, { markup: b.reply_markup }) }),
  editMessageText(b) {
    const m = fake.messages.get(b.message_id);
    if (!m) return refuse(400, 'Bad Request: message to edit not found');
    Object.assign(m, { text: b.text, markup: b.reply_markup });
    return true;
  },
  deleteMessages(b) {
    assert.equal(b.chat_id, USER);
    assert(b.message_ids.length >= 1 && b.message_ids.length <= 100, 'at most 100 ids a call');
    const found = b.message_ids.map(id => fake.messages.get(id)).filter(Boolean);
    if (found.some(m => seconds() - m.date > 2 * DAY)) return refuse(400, "Bad Request: message can't be deleted for everyone");
    found.forEach(m => fake.messages.delete(m.id));
    return true;
  },
};
const server = createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', async () => {
    const method = req.url.split('/').pop(), b = JSON.parse(body || '{}');
    const trouble = fake.trouble(method, b);
    fake.calls.push({ method, b });
    if (trouble === 'down') return req.socket.destroy();
    const got = trouble || await (METHODS[method] || (() => true))(b);
    res.end(JSON.stringify(got.ok === false ? got : { ok: true, result: got }));
  });
});
await new Promise(r => { server.listen(0, '127.0.0.1', r); });
process.env.AP_TELEGRAM_API = `http://127.0.0.1:${server.address().port}`;
const { createTelegram } = await import('../src/server/telegram.mjs');

const make = () => createTelegram({
  dataDir: dir, getChats: () => [CHAT], getChat: id => id === CHAT.id ? { ...CHAT, active: true } : null,
  conversation: async () => ({ turns: agent.turns, steps: [] }),
  sendToAgent: async (chat, msg) => { toAgent.push(msg.text); },
  cancelRun: async id => { agent.cancelled.push(id); return agent.open; },
  models: () => ({ models: [], open: false }), setModel: async () => {}, state: async () => ({}),
});
const write = (text, extra = {}, from = USER) => {
  const id = from === USER ? add(text) : 1;
  const message = { message_id: id, date: seconds(), chat: { id: from, type: 'private' }, text, ...extra };
  fake.updates.push({ update_id: fake.update++, message });
  return id;
};
const tap = (id, data) => {
  const message = { message_id: id, chat: { id: USER } };
  fake.updates.push({ update_id: fake.update++, callback_query: { id: 'q', data, message } });
};
const shown = () => [...fake.messages.values()];
const find = pattern => shown().find(m => pattern.test(m.text));
const deletions = () => fake.calls.filter(c => c.method === 'deleteMessages');
const fill = (n, extra) => Array.from({ length: n }, () => add('filler', extra));
const clear = async (pattern = /^This window was/) => {
  write('/clear');
  return until('the note', () => find(pattern));
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agent-pool-clear-'));
  fake = fresh(); toAgent = [];
  agent = { turns: [], open: true, cancelled: [] };
  tg = make();
  const { link } = await tg.connect(TOKEN).then(() => tg.view());
  write(`/start ${link.split('=')[1]}`);
  await until('the link', () => find(/^Linked/));
});
afterEach(async () => {
  tg.close();
  await tg.disconnect();
  rmSync(dir, { recursive: true, force: true });
});
after(() => {
  server.close();
  server.closeAllConnections();
});

test('it is in the menu, and needs neither an open chat nor the right to write', async () => {
  const menu = await until('the menu', () => fake.calls.find(c => c.method === 'setMyCommands'));
  assert.match(menu.b.commands.find(c => c.command === 'clear').description, /only this window/);
  const note = await clear();
  assert.deepEqual(shown(), [note], 'only the note is left');
  assert.match(note.text, /was emptied\. Your chats with agents go on/);
  assert(note.markup.keyboard, 'the buttons under the text field come with it');
  assert.deepEqual(toAgent, []);
});

test('over 100 messages, some from before a restart; the chat stays picked and the agent hears nothing', async () => {
  await tg.setOptions({ control: true });
  tap(1, await openButton());
  await until('the chat to open', () => find(/Everything you type goes there/));
  fill(340);
  tg.close();
  tg = make(); await tg.init();
  const note = await clear();
  assert.deepEqual(shown(), [note]);
  assert(deletions().length >= 4);
  assert.match(JSON.stringify(note.markup), /Exit chat.*To: shop/);
  write('still there?');
  await until('the message to the agent', () => toAgent.length);
  assert.deepEqual(toAgent, ['still there?']);
});
async function openButton() {
  write('/chats');
  return (await until('the list', () => find(/^Tap a chat/))).markup.inline_keyboard[0][0].callback_data;
}

test('nothing to delete, and twice in a row', async () => {
  await clear();
  const first = find(/was emptied/).id;
  write('/clear'); write('/clear');
  const note = await until('a new note', () => shown().find(m => m.id > first && /was emptied/.test(m.text)));
  await sleep(300);
  assert.deepEqual(shown(), [note], 'one note for both');
});

test('messages over two days old stay, and the note says so', async () => {
  fake.messages.clear();
  fill(250, { date: seconds() - 3 * DAY });
  const border = fake.last;
  fill(130);
  const note = await clear(/^This window was/);
  assert.match(note.text, /over two days old\. Remove them in Telegram itself/);
  assert.equal(shown().filter(m => m.id > border).length, 1, 'all that is newer is gone');
  assert.equal(shown().filter(m => m.id <= border).length, 250);
  assert(deletions().length < 40, `the border is found quickly: ${deletions().length} calls`);
});

test('a single message that is refused does not end the walk', async () => {
  fill(50);
  const odd = add('a dice', { date: seconds() - 3 * DAY });
  fill(50);
  await clear();
  assert.deepEqual(shown().filter(m => !/^This window/.test(m.text)).map(m => m.id), [odd]);
});

test('429: waits as long as told, while answers and commands go on', async () => {
  let refused = 0, at = 0;
  fake.trouble = m => {
    if (m !== 'deleteMessages' || refused) return null;
    refused = 1; at = Date.now();
    return refuse(429, 'Too Many Requests: retry after 2', { retry_after: 2 });
  };
  write('/clear');
  await until('the refusal', () => refused);
  tg.alert('An alert meanwhile'); write('/help');
  await until('both', () => find(/An alert meanwhile/) && find(/^Use the buttons/));
  assert(Date.now() - at < 1500, 'neither waited');
  assert.equal(deletions().length, 1);
  await until('the note', () => find(/was emptied/));
  assert(Date.now() - at >= 1900);
  assert(find(/An alert meanwhile/), 'what came after /clear stays');
});

test('429 for longer than is sensible: gives up and says when to try again', async () => {
  fake.trouble = m => m === 'deleteMessages' ? refuse(429, 'Too Many Requests: retry after 600', { retry_after: 600 }) : null;
  const note = await clear(/was not emptied/);       // nothing was deleted yet
  assert.match(note.text, /again in 10 min/);
  assert.equal(deletions().length, 1);
  fake.trouble = () => null;
  await clear(/was emptied/);
});

test('Telegram out of reach: a few tries, nothing lost, and it can be sent again', async () => {
  const asked = tg.ask(CHAT, { tool: 'Bash', input: { command: 'ls', description: 'List files' } });
  const id = (await until('the request', () => find(/List files/))).id;
  const sends = () => fake.calls.filter(c => c.method === 'sendMessage' && /List files/.test(c.b.text)).length;
  fake.trouble = m => /deleteMessages|sendMessage/.test(m) ? 'down' : null;
  write('/clear');
  await until('three more tries', () => sends() === 4);
  fake.trouble = () => null;
  const note = await until('the note', () => find(/not emptied\. Could not reach Telegram\. Send \/clear again/));
  assert(!/was emptied/.test(note.text));
  assert.equal(deletions().length, 0);
  tap(id, find(/List files/).markup.inline_keyboard[0][0].callback_data);
  assert.equal((await asked).hookSpecificOutput.decision.behavior, 'allow');
});

test('out of reach while deleting: a few tries, then it says that not all is gone', async () => {
  fill(150);
  fake.trouble = m => m === 'deleteMessages' && deletions().length ? 'down' : null;
  const note = await clear(/not fully emptied/);
  assert.match(note.text, /Could not reach Telegram/);
  assert.equal(deletions().length, 4);
});

test('a long plan that cannot be asked again keeps all its messages', async () => {
  tg.ask(CHAT, { tool: 'ExitPlanMode', input: { plan: 'A step of the plan.\n'.repeat(400) } });
  await until('the plan', () => find(/plan above/) && shown().filter(m => /A step/.test(m.text)).length === 3);
  const before = shown().map(m => m.id);
  fake.trouble = (m, b) => m === 'sendMessage' && /plan above/.test(b.text)
    ? refuse(429, 'Too Many Requests: retry after 600', { retry_after: 600 }) : null;
  const note = await clear(/^This window was not emptied/);
  assert.match(note.text, /again in 10 min/);
  assert.equal(deletions().length, 0);
  assert(before.every(id => fake.messages.has(id)));
  fake.trouble = () => null;
  await clear(/was emptied/);
  assert.equal(shown().filter(m => /A step/.test(m.text)).length, 3);
  assert.equal(shown().filter(m => /plan above/.test(m.text)).length, 1);
});

test('a request, a long plan and a half answered question are asked again below', async () => {
  const command = tg.ask(CHAT, { tool: 'Bash', input: { command: 'ls', description: 'List files' } });
  const plan = tg.ask(CHAT, { tool: 'ExitPlanMode', input: { plan: 'A step of the plan.\n'.repeat(200) } });
  const options = ['Red', 'Blue'].map(label => ({ label }));
  const questions = [{ question: 'Which colors?', options, multiSelect: true }];
  const question = tg.ask(CHAT, { tool: 'AskUserQuestion', input: { questions } });
  const button = (pattern, row) => {
    const m = find(pattern);
    return [m.id, m.markup.inline_keyboard[row][0].callback_data];
  };
  await until('all three', () => find(/List files/) && find(/plan above/) && find(/Which colors/) && find(/A step of the plan/));
  tap(...button(/Which colors/, 1));
  await until('the tick', () => /\[x\] Blue/.test(JSON.stringify(find(/Which colors/).markup)));
  const top = fake.last;
  await clear();
  await until('the plan', () => find(/A step of the plan/));
  assert(shown().every(m => m.id > top));
  assert.equal(shown().filter(m => /List files/.test(m.text)).length, 1);
  assert.match(JSON.stringify(find(/Which colors/).markup), /\[x\] Blue/, 'what was ticked stays ticked');
  tap(...button(/Which colors/, 2)); tap(...button(/plan above/, 0));
  write('No, use find', { reply_to_message: { message_id: find(/List files/).id } });
  assert.deepEqual((await question).hookSpecificOutput.decision.updatedInput.answers, { 'Which colors?': 'Blue' });
  assert.equal((await plan).hookSpecificOutput.decision.behavior, 'allow');
  assert.match((await command).hookSpecificOutput.decision.message, /No, use find/);
});

test('a message of the user that waits for a chat is asked about again', async () => {
  await tg.setOptions({ control: true });
  write('Please fix it');
  await until('the question', () => find(/^Which chat/));
  await clear();
  const again = await until('the question again', () => find(/^Which chat/));
  tap(again.id, again.markup.inline_keyboard[0][0].callback_data);
  await until('the message to the agent', () => toAgent.length);
  assert.deepEqual(toAgent, ['Please fix it']);
});

test('one that was asked about below /clear is not asked about twice', async () => {
  await tg.setOptions({ control: true });
  let refused = false;
  fake.trouble = m => {
    if (m !== 'deleteMessages' || refused) return null;
    refused = true;
    return refuse(429, 'Too Many Requests: retry after 1', { retry_after: 1 });
  };
  write('/clear');
  await until('the refusal', () => refused);
  write('Please fix it');
  await until('the question', () => find(/^Which chat/));
  await until('the note', () => find(/was emptied/));
  await sleep(200);
  assert.equal(shown().filter(m => /^Which chat/.test(m.text)).length, 1);
});

test('a command is the whole word: longer ones are the agent\'s', async () => {
  await tg.setOptions({ control: true });
  tap(1, await openButton());
  await until('the chat to open', () => find(/Everything you type goes there/));
  const theirs = ['clear', 'model', 'mode', 'exit', 'stop', 'on', 'off', 'ultracode', 'effort', 'chats', 'last', 'steps', 'start', 'help']
    .map(c => `/${c}-something now`);
  theirs.forEach(c => write(c));
  await until('all of them', () => toAgent.length === theirs.length);
  assert.deepEqual(toAgent, theirs);
  assert.equal(deletions().length, 0);
  write('/clear@pool_bot');
  await until('the note', () => find(/was emptied/));
  assert.equal(toAgent.length, theirs.length);
});

test('/stop: stops the open chat, and says so when there is nothing to stop', async () => {
  const say = async (text, pattern) => {
    const from = fake.last;
    write(text);
    await until(String(pattern), () => shown().find(m => m.id > from + 1 && pattern.test(m.text)));
  };
  await say('/stop', /Writing to agents is off/);
  await tg.setOptions({ control: true });
  await say('/stop', /Open a chat first/);
  tap(1, await openButton());
  await until('the chat to open', () => find(/Everything you type goes there/));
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

test('a running Working message starts anew, and one that is deleted by hand too', async () => {
  const step = text => tg.step(CHAT, { at: Date.now(), text });
  step('Read a file');
  const first = (await until('the steps', () => find(/^Working/))).id;
  await clear();
  const second = await until('new steps', () => find(/^Working/));
  assert(second.id > first);
  assert.match(second.text, /Read a file/);
  fake.messages.delete(second.id);
  step('Run a command');
  const third = await until('steps once more', () => find(/^Working/), 15_000);
  assert.match(third.text, /Run a command/);
  assert.equal(shown().filter(m => /^Working/.test(m.text)).length, 1);
});

test('a stranger and a stale command do nothing', async () => {
  const before = shown().length;
  write('/clear', {}, 666);
  write('/clear', { date: seconds() - 600 });
  write('/help');
  await until('the help', () => find(/^Use the buttons/));
  await sleep(200);
  assert.equal(deletions().length, 0);
  assert.equal(shown().length, before + 3);
});
