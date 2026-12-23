// What a settings file holds and how much of it survives connecting: the user's values, odd shapes and formats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editor, entry, ENV_KEY, POOL, variables } from './support/editor-home.mjs';

const around = value => `{\n  "${ENV_KEY}": ${value}\n}\n`;

test('commas and comments around the variables are read', async () => {
  const { ide, id, read } = editor(around('[\n    // mine\n    { "name": "A", "value": "1", }, /* and */\n  ],'));
  await ide.connect(id);
  assert.deepEqual(variables(read()), [entry('A', '1'), POOL]);
});

test('strings elsewhere that look like comments or commas are not touched', async () => {
  const other = '"a // b": "/* not a comment */ ,} ,]",\n  "path": "C:\\\\x \\" }"';
  const { ide, id, read } = editor(`{\n  ${other}\n}\n`);
  await ide.connect(id);
  assert(read().includes(other));
});

test('a value of the user that holds a comma before a bracket is changed', async () => {
  const { ide, id, read } = editor(around('[{ "name": "MY_OWN", "value": "list, ] and, }" }]'));
  await ide.connect(id);
  assert(read().includes('"value": "list ] and }"'), read());
});

test('entries are written anew: extra fields, nameless entries, comments inside and types are lost', async () => {
  const list = '[ /* why */ { "name": "N", "value": 5, "extra": true }, { "value": "x" }, "text", null, { "name": "E" } ]';
  const { ide, id, read } = editor(around(list));
  await ide.connect(id);
  assert.deepEqual(variables(read()), [entry('N', '5'), entry('E', ''), POOL]);
  assert(!read().includes('why'));
});

test('a value that is not a list is replaced, and comes back as an empty list', async () => {
  const { ide, id, read } = editor(around('{ "MY_OWN": "1" }'));
  await ide.connect(id);
  assert.deepEqual(variables(read()), [POOL]);
  await ide.disconnect(id);
  assert.deepEqual(variables(read()), []);
});

// An editor takes the last of two members with one name; Agent Pool reads and writes the first.
test('of a key written twice only the first is changed', async () => {
  const second = `"${ENV_KEY}": [{ "name": "HTTPS_PROXY", "value": "http://proxy.example.com" }]`;
  const { ide, id, read } = editor(`{\n  "${ENV_KEY}": [],\n  ${second}\n}\n`);
  await ide.connect(id);
  assert(read().includes(second));
  assert.deepEqual(JSON.parse(read())[ENV_KEY], [entry('HTTPS_PROXY', 'http://proxy.example.com')]);
  const listed = (await ide.list()).ides.find(i => i.id === id);
  assert.equal(listed.state, 'connected');
});

test('a byte order mark stays; Windows line ends end up mixed', async () => {
  const marked = editor('\uFEFF{\r\n  "a": 1\r\n}\r\n');
  await marked.ide.connect('vscode');
  assert(marked.read().startsWith('\uFEFF{\r\n  "a": 1'));
  assert.match(marked.read(), /[^\r]\n/);
  assert.deepEqual(variables(marked.read()), [POOL]);
});

test('a last member with a comment keeps the comment on its line', async () => {
  const { ide, id, read } = editor('{\n  "a": 1 // one\n}\n');
  await ide.connect(id);
  assert.match(read(), /"a": 1, \/\/ one\n/);
  await ide.disconnect(id);
  assert.match(read(), /^\{\n  "a": 1 \/\/ one\n\}\n$/);
});
