// A topic for each chat: where answers go, whom what is typed reaches, and what happens when Telegram does not play along.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { sleep, stopAll, until } from './support/telegram-rig.mjs';
import { refuse, topicWindow } from './support/topic-window.mjs';

after(stopAll);
const keys = m => m.reply_markup.keyboard.flat().map(b => b.text);

test('each chat gets one topic, also when much is sent at once', async () => {
  const w = await topicWindow();
  for (let i = 0; i < 3; i++) for (const id of ['A', 'B']) w.answer(id, `answer ${i} of ${id}`, Date.now() + i);
  await until('all', () => w.sent.length === 6);
  assert.deepEqual(w.threads.map(x => x.name), ['shop · first', 'shop · second']);
  const [a, b] = w.threads.map(x => x.id);
  assert.deepEqual(w.sent.map(m => m.thread), [a, b, a, b, a, b]);
  assert.doesNotMatch(w.sent[0].html, /first/, 'the topic has the name');
  assert.deepEqual(keys(w.sent[0]), ['Model', 'Mode', 'Stop']);
});
test('what is typed in a topic goes to its agent, whatever it answers, with pictures', async () => {
  const w = await topicWindow(), a = await w.withTopic('A'), b = await w.withTopic('B');
  w.say('to a', a);
  w.say('to b', b, { reply_to_message: { message_id: b, forum_topic_created: { name: 'x' } } });
  w.say('unknown', a, { reply_to_message: { message_id: 3 } });
  w.say('', b, { photo: [{ file_id: 'p', file_size: 10 }], caption: 'look' });
  await until('all', () => w.got.length === 4);
  assert.deepEqual(w.got.map(([id, m]) => [id, m.text]), [['A', 'to a'], ['B', 'to b'], ['A', 'unknown'], ['B', 'look']]);
  assert.deepEqual(w.got[3][1].images, [{ type: 'image/jpeg', data: Buffer.from('a picture').toString('base64') }]);
});
test('several pictures sent together stay in their topic', async () => {
  const w = await topicWindow(), a = await w.withTopic('A'), b = await w.withTopic('B');
  for (const id of ['p', 'q']) w.say('', a, { photo: [{ file_id: id, file_size: 10 }], media_group_id: 'g' });
  w.say('for b', b);
  await until('sent', () => w.got.length === 2);
  assert.deepEqual(w.got.map(([id, m]) => [id, m.images.length]), [['B', 0], ['A', 2]]);
});
test('in the main window a message asks for its chat, and its keys are those of the pool', async () => {
  const w = await topicWindow();
  await w.withTopic('A');
  w.say('for whom');
  const m = await w.wait(/Which chat is this for/);
  assert.equal(m.thread, null);
  w.press(m.reply_markup.inline_keyboard[1][0].callback_data, m);
  await until('sent', () => w.got.length);
  assert.deepEqual(w.got[0][0], 'B');
  w.say('/model');
  const n = await w.wait(/Do that in the topic of a chat/);
  assert.deepEqual([n.thread, keys(n)], [null, ['Pool']]);
});
test('what is said about a message is said in its topic', async () => {
  const w = await topicWindow({ sendToAgent: async () => { throw new Error('the proxy is off.'); } }), a = await w.withTopic('A');
  w.say('go', a);
  assert.equal((await w.wait(/Not sent: the proxy is off/)).thread, a);
  w.say('', a, { sticker: {} });
  assert.equal((await w.wait(/Only text and pictures/)).thread, a);
  w.telegram.alert('Quota is nearly out.');
  assert.equal((await w.wait(/nearly out/)).thread, null);
});
test('a topic that was deleted is made again', async () => {
  const w = await topicWindow(), a = await w.withTopic('A');
  w.trouble = (m, b) => (b.message_thread_id === a ? refuse(400, 'Bad Request: message thread not found') : null);
  w.answer('A', 'after that');
  const m = await w.wait(/after that/);
  assert.deepEqual([m.thread !== a, m.thread], [true, w.threads.at(-1).id]);
});
test('without a topic to be had it goes into the main window, with its name', async () => {
  const w = await topicWindow();
  w.trouble = m => (m === 'createForumTopic' ? refuse(400, 'Bad Request: not enough rights') : null);
  await w.telegram.notice(w.chats[0], 'Something.');
  assert.match((await w.wait(/Something/)).html, /shop · first/);
});
test('a rich message that is refused comes the old way', async () => {
  const w = await topicWindow();
  w.trouble = m => (m === 'sendRichMessage' ? refuse(400, 'Bad Request: RICH_MESSAGE_INVALID') : null);
  w.answer('A', '**All** done');
  assert.equal((await w.wait(/done/)).text, '<b>All</b> done');
});
test('a request has colored buttons and its details in it, and closes', async () => {
  const w = await topicWindow(), run = 'rm -rf <x> && echo "ok"';
  const answered = w.telegram.ask(w.chats[1], { tool: 'Bash', input: { command: run } });
  const m = await w.wait(/Asks to/), [accept, no] = m.reply_markup.inline_keyboard.flat();
  assert.deepEqual([accept.style, no.style, m.reply_markup.inline_keyboard.length], ['success', 'danger', 1]);
  assert.match(m.html, /<details><summary>Details<\/summary><pre>rm -rf &lt;x&gt; &amp;&amp; echo "ok"<\/pre><\/details>/);
  assert.equal(m.thread, w.threads[0].id);
  w.press(accept.callback_data, m);
  assert.equal((await answered).hookSpecificOutput.decision.behavior, 'allow');
  await until('closed', () => /Accepted/.test(m.html));
});
test('/clear removes the topic of its chat alone, and not while something is asked in it', async () => {
  const w = await topicWindow(), a = await w.withTopic('A');
  const deleted = () => w.calls.filter(([m]) => /^delete/.test(m));
  w.say('/clear');
  await w.wait(/Send \/clear in the topic/);
  w.telegram.ask(w.chats[0], { tool: 'Bash', input: { command: 'ls' } });
  const m = await w.wait(/Asks to/);
  w.say('/clear', a);
  await w.wait(/waits for an answer/);
  assert.deepEqual(deleted(), []);
  w.press(m.reply_markup.inline_keyboard[0][1].callback_data, m);
  await until('closed', () => /Refused/.test(m.html));
  w.say('/clear', a);
  await until('removed', () => deleted().length);
  assert.deepEqual(deleted(), [['deleteForumTopic', { chat_id: 42, message_thread_id: a }]]);
  await sleep(50);
  w.answer('A', 'and on');
  assert.notEqual((await w.wait(/and on/)).thread, a);
});
test('a stranger\'s message and one of Telegram itself reach nobody', async () => {
  const w = await topicWindow(), a = await w.withTopic('A'), n = w.sent.length;
  w.say('hello', a, { chat: { id: 7, type: 'private' } });
  w.say('', a, { pinned_message: { message_id: 1 } });
  w.say('', a, { forum_topic_edited: { name: 'x' } });
  w.say('mine', a);
  await until('mine', () => w.got.length);
  assert.deepEqual([w.got.map(([, m]) => m.text), w.sent.length], [['mine'], n]);
});
test('topics that Telegram allows after an update are taken up, with the new commands', async () => {
  const w = await topicWindow({ saved: { topicMode: false, current: 'A' } });
  await w.wait(/Each chat gets a topic of its own/);
  const commands = w.calls.filter(([m]) => m === 'setMyCommands').at(-1)[1].commands.map(c => c.command);
  assert.deepEqual(commands, ['model', 'mode', 'stop', 'clear', 'pool', 'accounts', 'proxy', 'settings']);
});
