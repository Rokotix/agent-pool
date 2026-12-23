// Settings files that are broken, cannot be written or are links, and the copies made of them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { editor, ENV_KEY, POOL, variables } from './support/editor-home.mjs';

const BROKEN = ['{', '[]', '"text"', '{ "a": 1', '{ "a" 1 }', '{ "a": 1 "b": 2 }', '{ a: 1 }', '{ "a": "open }',
  '{ /* open', '{ "a": { "b": 1 }', '{ "a": 1,, }', `{ "${ENV_KEY}": [ { "name": } ] }`,
  // These get past the reading of the top level and are caught before the write.
  '{ "a": { b } }', '{ "a": tru }', '{} and more'];

test('a broken file is never written over, by connecting or disconnecting', async () => {
  for (const text of BROKEN) {
    const { ide, id, read, backups, state } = editor(text);
    await assert.rejects(ide.connect(id), Error, text);
    await assert.rejects(ide.disconnect(id), Error, text);
    assert.deepEqual([read(), backups(), state()], [text, [], null], text);
  }
});

const skip = process.platform === 'win32' || process.getuid?.() === 0 ? 'needs file permissions' : false;

test('a read-only file is replaced all the same, and stays read-only', { skip }, async () => {
  const { ide, id, file, read } = editor('{}');
  chmodSync(file, 0o444);
  await ide.connect(id);
  assert.deepEqual(variables(read()), [POOL]);
  assert.equal(statSync(file).mode & 0o777, 0o444);
});

test('in a folder that cannot be written the file stays and nothing is remembered', { skip }, async t => {
  const { ide, id, file, read, backups, state } = editor('{}');
  chmodSync(dirname(file), 0o555);
  t.after(() => chmodSync(dirname(file), 0o755));
  await assert.rejects(ide.connect(id), { code: 'EACCES' });
  assert.deepEqual([read(), state()], ['{}', null]);
  assert.equal(backups().length, 1, 'the copy was made before the failure');
});

test('a file that cannot be read is not written over', { skip }, async t => {
  const { ide, id, file } = editor('{}');
  chmodSync(file, 0o000);
  t.after(() => chmodSync(file, 0o644));
  await assert.rejects(ide.connect(id), { code: 'EACCES' });
  const listed = (await ide.list()).ides.find(i => i.id === id);
  assert.match(listed.error, /^settings\.json could not be read: EACCES/);
  assert.deepEqual([listed.state, listed.current], ['none', '\u2014']);
});

test('when no copy can be made, the settings are left alone', async () => {
  const { ide, id, data, read, state } = editor('{}');
  writeFileSync(join(data, 'ide-backups'), 'a file where the folder should be');
  await assert.rejects(ide.connect(id), { code: 'EEXIST' });
  assert.deepEqual([read(), state()], ['{}', null]);
});

test('settings kept behind a link: the link becomes a plain file', { skip: process.platform === 'win32' }, async () => {
  const { ide, id, home, file, read } = editor('{}');
  const real = join(home, 'dotfiles', 'settings.json');
  mkdirSync(dirname(real));
  renameSync(file, real);
  symlinkSync(real, file);
  await ide.connect(id);
  assert.equal(lstatSync(file).isSymbolicLink(), false);
  assert.equal(readFileSync(real, 'utf8'), '{}', 'the file the user keeps is not the one changed');
  assert.deepEqual(variables(read()), [POOL]);
});

// The settings can hold passwords (a proxy address, a token in a variable).
test('copies and remembered values are readable by more people than the file they came from', { skip }, async () => {
  const secret = 'http://name:made-up-password@proxy.example.com';
  const { ide, id, file, backups, stateFile } = editor(`{ "${ENV_KEY}": [{ "name": "HTTPS_PROXY", "value": "${secret}" }] }`);
  chmodSync(file, 0o600);
  const mask = process.umask(0o022);
  await ide.connect(id).finally(() => process.umask(mask));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(backups()[0]).mode & 0o777, 0o644);
  assert.equal(statSync(stateFile).mode & 0o777, 0o644);
  assert(readFileSync(stateFile, 'utf8').includes(secret));
});

test('a damaged record of what was there counts as none', async () => {
  const { ide, id, stateFile, read, state } = editor('{}');
  await ide.connect(id);
  writeFileSync(stateFile, '{ damaged');
  await ide.disconnect(id);
  assert.deepEqual([read().includes('ANTHROPIC_BASE_URL'), state()], [false, {}]);
});
