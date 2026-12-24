// The launcher for editors on Windows (src/windows/claude-in-editor.cs), started for real: what it is given reaches the
// program unchanged, whether it goes through route-wrapper.mjs or not. Echo programs stand for Claude Code and the wrapper.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stopAll, throwawayFolder, track } from './support/cleanup.mjs';

const BUILT = resolve(fileURLToPath(import.meta.url), '..', '..', 'build', 'windows', 'claude-in-editor.exe');
const skip = (process.platform !== 'win32' && 'the launcher is for Windows only')
  || (!existsSync(BUILT) && 'the launcher is not built: npm run build:windows');
const NODE = process.execPath;
const CHAT = ['--input-format', 'stream-json'];
const LONGEST = 32000;                              // LongestLine in the launcher

// Says which script ran and with what; AP_ECHO makes it pass its input on, or fail with a code and error output.
const ECHO = `if (process.env.AP_ECHO === 'pipe') process.stdin.pipe(process.stdout);
else if (process.env.AP_ECHO === 'fail') {
  process.stderr.write(Buffer.from(process.env.AP_ERR, 'base64'));
  process.exitCode = Number(process.env.AP_CODE);
} else process.stdout.write(JSON.stringify({ ran: process.argv[1], node: process.execPath, args: process.argv.slice(2) }));`;

const NASTY = [
  'say "hello"', '"', "it's 'quoted'", '  spaces  around  ', 'tab\there', 'C:\\dir\\file', 'ends with backslash\\',
  'two at the end\\\\', 'back\\"quote', 'with space\\', '', 'tin nhắn từ điện thoại', 'ti\u0301n (decomposed)',
  '%PATH% ^ & | < > ! $HOME', 'line one\nline two', '--',
];

after(stopAll);

/** The built launcher in a folder of its own, with the list beside it that `list` makes of the usual three paths. */
function rig(list = paths => paths) {
  // A space and an accent: the launcher's own path then has to be quoted, and so have the paths in its list.
  const dir = join(throwawayFolder(), 'with space é');
  mkdirSync(dir);
  const launcher = join(dir, 'claude-in-editor.exe'), echo = join(dir, 'echo.mjs');
  const wrapper = join(dir, 'wrapper.mjs'), route = join(dir, 'route.json');
  copyFileSync(BUILT, launcher);
  writeFileSync(echo, ECHO);
  writeFileSync(wrapper, ECHO);
  const lines = list([NODE, wrapper, route]);
  if (lines) writeFileSync(join(dir, 'claude-in-editor.txt'), `${lines.join('\n')}\n`);
  return { dir, launcher, echo, wrapper, route };
}

/** Runs a program to its end. A string for `args` is put on the command line exactly as it is. */
function run(program, args, { input, env } = {}) {
  const raw = typeof args === 'string';
  const child = track(spawn(program, raw ? [args] : args, {
    env: { ...process.env, ...env }, timeout: 60_000, windowsHide: true,
    windowsVerbatimArguments: raw, argv0: raw ? `"${program}"` : undefined,
  }));
  const out = [], err = [];
  child.stdout.on('data', d => out.push(d));
  child.stderr.on('data', d => err.push(d));
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  return new Promise((done, failed) => {
    child.on('error', failed);
    child.on('close', code => done({ code, out: Buffer.concat(out), err: Buffer.concat(err) }));
  });
}

/** What the echo program that ran has to say. */
async function said(program, args) {
  const { code, out, err } = await run(program, args);
  assert.equal(err.toString(), '');
  assert.equal(code, 0);
  return JSON.parse(out.toString());
}

const direct = (r, args) => ({ ran: r.echo, node: NODE, args });
const through = (r, rest) => ({ ran: r.wrapper, node: NODE, args: [r.route, ...rest] });

test('a chat goes through the three paths of the list, with the arguments unchanged', { skip }, async () => {
  const r = rig();
  // A program that is not there: only the way through the list can answer.
  const rest = ['C:\\nowhere\\claude.exe', '-p', ...CHAT, '--verbose'];
  assert.deepEqual(await said(r.launcher, rest), through(r, rest));
  assert.deepEqual(await said(r.launcher, [NODE, r.echo, ...CHAT]), through(r, [NODE, r.echo, ...CHAT]));
});

test('quotes, spaces, backslashes, diacritics and an empty argument arrive as they were', { skip }, async () => {
  const r = rig();
  assert.deepEqual(await said(r.launcher, [NODE, r.echo, ...NASTY]), direct(r, NASTY));
  const chat = [NODE, r.echo, ...CHAT, ...NASTY];
  assert.deepEqual(await said(r.launcher, chat), through(r, chat));
});

test('a command line written by hand is read the same with the launcher and without', { skip }, async () => {
  const r = rig();
  const tail = 'one   two\t"three four" a""b "" """ x\\"y \\\\server\\share "C:\\dir\\\\" \'a b\' tin^nhắn "not closed  ';
  const program = `"${NODE}" "${r.echo}"`;
  const bare = await said(NODE, `"${r.echo}" ${tail}`);
  assert.deepEqual(await said(r.launcher, `${program} ${tail}`), bare);
  const chat = `--input-format stream-json ${tail}`;
  const bareChat = await said(NODE, `"${r.echo}" ${chat}`);
  assert.deepEqual(await said(r.launcher, `${program} ${chat}`), through(r, [NODE, r.echo, ...bareChat.args]));
});

test('what is not a chat is started directly', { skip }, async () => {
  const r = rig();
  const others = [
    [], ['--version'], ['--input-format', 'text'], ['--input-format=stream-json'], ['--input-format stream-json'],
    ['--input-format', 'stream-jsonl'], ['--output-format', 'stream-json'], ['stream-json', '--input-format'],
  ];
  for (const args of others) assert.deepEqual(await said(r.launcher, [NODE, r.echo, ...args]), direct(r, args), args.join(' | '));
});

test('a chat still starts when the list or what it names is missing', { skip }, async () => {
  const gone = 'C:\\nowhere\\gone';
  const lists = {
    'no list': () => null,
    'no node': ([, script, route]) => [gone, script, route],
    'no script': ([node, , route]) => [node, gone, route],
    'two lines only': ([node, script]) => [node, script],
    'empty list': () => [],
  };
  for (const [what, list] of Object.entries(lists)) {
    const r = rig(list), args = [...CHAT, ...NASTY];
    assert.deepEqual(await said(r.launcher, [NODE, r.echo, ...args]), direct(r, args), what);
  }
});

test('a chat whose line through node would be too long is started directly', { skip }, async () => {
  const r = rig();
  const prefix = `"${NODE}" "${r.wrapper}" "${r.route}" `, rest = `"${NODE}" "${r.echo}" ${CHAT.join(' ')} `;
  const padTo = length => 'x'.repeat(length - rest.length);
  const longest = padTo(LONGEST - prefix.length);
  assert.deepEqual(await said(r.launcher, rest + longest), through(r, [NODE, r.echo, ...CHAT, longest]));
  // One more than fits, and a line that is longer than the limit before anything is put in front of it.
  for (const pad of [`${longest}x`, padTo(LONGEST + 300)]) {
    assert.deepEqual(await said(r.launcher, rest + pad), direct(r, [...CHAT, pad]), `${pad.length} letters`);
  }
});

test('the exit code and the error output come back unchanged', { skip }, async () => {
  const r = rig();
  const sent = Buffer.concat([Buffer.from('lỗi "x"\r\nplain\n\0'), Buffer.from([255, 254, 128]), randomBytes(2000)]);
  for (const args of [[NODE, r.echo], [NODE, r.echo, ...CHAT]]) {
    for (const code of [0, 3, 127, 255, 3221225477]) {
      const got = await run(r.launcher, args, { env: { AP_ECHO: 'fail', AP_CODE: String(code | 0), AP_ERR: sent.toString('base64') } });
      assert.equal(got.code, code);
      assert.deepEqual(got.err, sent);
      assert.equal(got.out.length, 0);
    }
  }
});

test('input and output pass through, to their end', { skip }, async () => {
  const r = rig();
  const input = Buffer.concat([Buffer.from('{"text":"tin nhắn"}\n\r\n\x1a\0'), randomBytes(3_000_000)]);
  for (const args of [[NODE, r.echo], [NODE, r.echo, ...CHAT]]) {
    const got = await run(r.launcher, args, { input, env: { AP_ECHO: 'pipe' } });
    assert.equal(got.code, 0);
    assert.equal(got.err.toString(), '');
    assert.ok(got.out.equals(input), `${got.out.length} of ${input.length} bytes`);
  }
});
