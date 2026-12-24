// The editors in Settings, Connect, drawn in Node with a stand-in that only holds the values.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const elements = new Map();
function element(selector) {
  if (!elements.has(selector)) {
    elements.set(selector, {
      dataset: {}, style: {}, innerHTML: '', addEventListener() {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    });
  }
  return elements.get(selector);
}
globalThis.document = { querySelector: element, querySelectorAll: () => [], addEventListener() {} };
globalThis.TOKEN = 'made-up';
globalThis.localStorage = { getItem: () => null, setItem() {} };
let ide = null;
globalThis.fetch = async () => new Response(JSON.stringify({ port: 1, supported: [], ides: [ide] }));
const { openIdes } = await import('../src/ui/js/settings/ide-list.mjs');

async function drawn(signIn, state = 'connected') {
  ide = { id: 'vscode', name: 'VS Code', state, current: '', extension: '2.1.41', signIn };
  openIdes();
  await new Promise(resolve => setTimeout(resolve, 50));
  return element('#ideList').innerHTML;
}

test('a sign-in that is missing or hidden has a text and a button', async () => {
  for (const [signIn, text, button] of [
    ['missing', /Not signed in to Claude here/, /data-ide-on="vscode">Skip sign-in</],
    ['unneeded', /Signed in to Claude here, but not using it/, /data-ide-on="vscode">Use my sign-in</],
  ]) {
    const html = await drawn(signIn);
    assert.match(html, text);
    assert.match(html, button);
    assert.match(html, /data-ide-off="vscode">Disconnect</);
  }
});

test('otherwise the row is as before', async () => {
  for (const signIn of ['ok', 'placeholder', null]) {
    const html = await drawn(signIn);
    assert.match(html, /Claude Code 2\.1\.41/);
    assert.doesNotMatch(html, /data-ide-on/);
  }
  assert.match(await drawn(null, 'none'), /data-ide-on="vscode" >Connect</);
});
