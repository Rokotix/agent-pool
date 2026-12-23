// Between the app and Claude Code: the program in the editor (route-wrapper.mjs), what decides where a message goes
// (deliver.mjs), and a run in the background (runner.mjs).
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { atEnd, folder, fromApp, ROOT, SESSION, sleep, start, stopAll, until } from './support/telegram-rig.mjs';

const skip = process.platform === 'win32' && 'the wrapper is not used on Windows';
// Echoes what it reads. {"many":n} makes it write n long lines; it goes on for a while after its input has ended.
const ECHO = `let rest = '';
process.stdin.setEncoding('utf8').on('data', d => {
  const lines = (rest + d).split('\\n');
  rest = lines.pop();
  for (const l of lines) {
    for (let k = 0; k < (JSON.parse(l).many || 0); k++) process.stdout.write(JSON.stringify({ k, pad: 'p'.repeat(3000) }) + '\\n');
    process.stdout.write(l + '\\n');
  }
}).on('end', () => setTimeout(() => process.exit(0), 1500));`;

after(stopAll);

async function wrapped() {
  const dir = folder(), sock = join(dir, 'r.sock'), echo = join(dir, 'echo.mjs');
  writeFileSync(echo, ECHO);
  const { createRoutes } = await fromApp('routes.mjs');
  const routes = createRoutes({ sock, before: async () => {}, moved() {} });
  await routes.listen();
  atEnd(() => routes.close());
  const wrapper = join(ROOT, 'src', 'server', 'route-wrapper.mjs');
  const child = start(process.execPath, [wrapper, sock, process.execPath, echo, '--resume', SESSION]);
  const c = { child, routes, out: '', err: '' };
  child.stdout.on('data', d => { c.out += d; });
  child.stderr.on('data', d => { c.err += d; });
  child.stdin.write('{"type":"first"}\n');
  await until('it runs', () => c.out.includes('first') && routes.has(SESSION));
  return c;
}

test('a message is refused once Claude Code\'s input is closed', { skip }, async () => {
  const { child, routes, out } = await wrapped();
  child.stdin.end();
  await sleep(200);
  await assert.rejects(routes.send(SESSION, { text: 'lost?' }), /just closed in the editor/);
  assert.ok(!out.includes('lost?'));
});

test('a message that waits for the editor to finish a line is refused when it closes instead', { skip }, async () => {
  const { child, routes } = await wrapped();
  child.stdin.write('{"type":"half');
  await sleep(200);
  const sent = assert.rejects(routes.send(SESSION, { text: 'lost?' }), /just closed in the editor/);
  await sleep(200);
  child.stdin.end();
  await sent;
});

test('one listener waits for room, however many lines there are', { skip }, async () => {
  const c = await wrapped();
  c.child.stdout.pause();
  c.child.stdin.write('{"many":2000}\n');
  await sleep(1000);
  c.child.stdout.resume();
  await until('all lines', () => c.out.includes('"many"'));
  assert.equal(c.out.trim().split('\n').length, 2002);
  assert.equal(c.err, '');
});

test('nothing is passed on while writing to agents is off', { skip }, async () => {
  const { createDeliver } = await fromApp('deliver.mjs');
  const options = { control: false }, asked = [];
  let free;
  const gate = new Promise(r => { free = r; });
  const deliver = createDeliver({
    dataDir: folder(), wrapTaken: () => [], telegram: { options },
    chats: { source: () => ({ kind: 'claude', cwd: '/', oneOff: true }) },
    proxyPort: () => { asked.push(1); return gate.then(() => null); },
  });
  const chat = { id: SESSION }, msg = { text: 'x', images: [] };
  await assert.rejects(deliver.sendToAgent(chat, msg, true), /is off/);
  assert.equal(asked.length, 0);
  options.control = true;
  const first = assert.rejects(deliver.sendToAgent(chat, msg), /proxy is off/);
  const second = assert.rejects(deliver.sendToAgent(chat, msg), /writing to agents is off/);
  await sleep(20);
  deliver.stop();            // off and on again: what waited is not sent
  free();
  await Promise.all([first, second]);
  assert.equal(asked.length, 1);
});

/** Runs `check` with a program of our own as `claude`. */
async function withClaude(script, check) {
  const dir = folder(), bin = join(dir, 'bin'), work = join(dir, 'work'), path = process.env.PATH;
  for (const d of [bin, work]) mkdirSync(d);
  writeFileSync(join(bin, 'claude'), script(work));
  chmodSync(join(bin, 'claude'), 0o755);
  process.env.PATH = `${bin}${delimiter}${path}`;
  try {
    await check(work);
  } finally {
    process.env.PATH = path;
  }
}

test('messages that wait can be dropped until the next run begins', { skip }, () => withClaude(
  () => '#!/bin/sh\necho x >> runs\nsleep 0.3\n', async work => {
    const { createDeliver } = await fromApp('deliver.mjs');
    const looked = [], over = [], none = () => null;
    const telegram = {
      options: { control: true }, linked: true, notice: none, sending: () => none, runEnded: id => over.push(id),
      modelOf: none, effortOf: none, modeOf: none,
    };
    const chats = {
      source: () => ({ kind: 'claude', cwd: work, oneOff: true }),
      scan: () => new Promise(done => { looked.push(done); }),
    };
    const deliver = createDeliver({ dataDir: folder(), chats, telegram, wrapTaken: () => [], proxyPort: async () => 1 });
    const chat = { id: SESSION };
    await deliver.sendToAgent(chat, { text: 'one' });
    await deliver.sendToAgent(chat, { text: 'two' });
    await until('the run is over', () => looked.length);
    assert.equal(deliver.runner.busy(SESSION), false);
    assert.equal(deliver.dropWaiting(SESSION), 1);
    assert.equal(deliver.dropWaiting(SESSION), 0);
    looked.shift()();
    await until('the second look', () => looked.length);
    looked.shift()();
    await until('told that it is over', () => over.length);
    await sleep(300);
    assert.equal(readFileSync(join(work, 'runs'), 'utf8'), 'x\n');
  }));

test('a second start that fails is reported, and does not end the app', { skip }, () => withClaude(
  work => `#!/bin/sh\nrmdir '${work}'\necho 'This session was started with another account' >&2\nexit 1\n`, async work => {
    const { createRunner } = await fromApp('runner.mjs');
    const runner = createRunner({ settings: () => '{}' });
    const how = await new Promise(onEnd => runner.run({ session: SESSION, cwd: work, text: 'x', onEnd }));
    assert.match(how.error, /folder of that chat is gone/);
    assert.ok(!existsSync(work) && !runner.busy(SESSION));
  }));
