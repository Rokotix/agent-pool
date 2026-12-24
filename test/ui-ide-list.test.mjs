// The editors in Settings, Connect, drawn in Node with a stand-in that only holds the values.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const elements = new Map();
function element(selector) {
  if (!elements.has(selector)) {
    elements.set(selector, {
      dataset: {}, style: {}, innerHTML: '', addEventListener() {}, insertAdjacentHTML() {}, append() {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    });
  }
  return elements.get(selector);
}
globalThis.document = { querySelector: element, querySelectorAll: () => [], addEventListener() {} };
globalThis.TOKEN = 'made-up';
globalThis.localStorage = { getItem: () => null, setItem() {} };
let ide = null, answer = { ok: true, log: [], extension: true };
const asked = [];
globalThis.fetch = async (path, options) => {
  if (options?.method !== 'POST') return page();
  asked.push([path, JSON.parse(options.body)]);
  return new Response(JSON.stringify(answer));
};
const page = () => new Response(JSON.stringify({ port: 1, supported: [], ides: [ide] }));
const { openIdes } = await import('../src/ui/js/settings/ide-list.mjs');

async function drawn(signIn, state = 'connected', more = {}) {
  ide = { id: 'vscode', name: 'VS Code', state, current: '', extension: '2.1.41', signIn, cli: true, ...more };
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

/** Presses the button of the row. @returns what the page says afterwards */
async function press(dataset) {
  const button = { dataset, textContent: '' };
  element('#ideList').onclick({ target: { closest: () => button } });
  await new Promise(resolve => setTimeout(resolve, 50));
  return element('#toast').textContent;
}

test('Connect is one press, also over another proxy: no question, and what comes back is said', async () => {
  for (const [state, said] of [['none', 'VS Code connected.'], ['other', 'VS Code connected. Disconnect puts back what it used before.']]) {
    asked.length = 0;
    await drawn(null, state);
    assert.equal(await press({ ideOn: 'vscode' }), said);
    assert.deepEqual(asked, [['/api/ide/connect', { id: 'vscode' }]]);
  }
  assert.equal(await press({ ideOff: 'vscode' }), 'VS Code disconnected.');
});

test('Claude Code that could not be installed is said, and can be tried again', async () => {
  answer = { ok: true, log: [], extension: false };
  await drawn(null, 'none', { extension: null });
  assert.match(await press({ ideOn: 'vscode' }), /could not be installed in it/);
  const html = await drawn(null, 'connected', { extension: null });
  assert.match(html, /class="err">Claude Code could not be installed here/);
  assert.match(html, /data-ide-on="vscode">Install Claude Code</);
});

test('windows that are still open are named in words, connected or not', async () => {
  for (const state of ['connected', 'none']) {
    assert.match(await drawn(null, state, { switching: 'waiting' }), /Open windows reload once their chats rest/);
    assert.match(await drawn(null, state, { switching: 'manual' }), /reload the window once/);
  }
});
