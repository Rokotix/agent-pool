// The Claude app's row in Settings, Connect, drawn in Node with a stand-in that only holds the values.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const elements = new Map();
const blank = () => ({ innerHTML: '', classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {} });
function element(selector) {
  if (!elements.has(selector)) elements.set(selector, blank());
  return elements.get(selector);
}
globalThis.document = { querySelector: element, querySelectorAll: () => [], addEventListener() {} };
globalThis.TOKEN = 'made-up';
let answer = null;
globalThis.fetch = async () => new Response(JSON.stringify(answer), { status: answer.status || 200 });
const { openClaudeApp } = await import('../src/ui/js/settings/claude-app.mjs');

async function drawn(more) {
  answer = { installed: true, state: 'none', outdated: false, managed: false, error: null, demo: false, ...more };
  await openClaudeApp();
  return element('#claudeAppRow').innerHTML;
}

test('each state has a text and the button that fits', async () => {
  for (const [more, text, button] of [
    [{}, /Uses your claude\.ai sign-in/, /"connect" >Connect</],
    [{ state: 'other' }, /Uses another gateway/, /"connect" >Connect</],
    [{ state: 'connected' }, /Opens without a sign-in/, /"disconnect">Disconnect</],
    [{ state: 'connected', outdated: true }, /New features can be turned on/, /"connect">Update<.*"disconnect">Disconnect</],
    [{ installed: false }, /Not installed/, /"connect" disabled>/],
    [{ managed: true }, /Set up by your organization/, /"connect" disabled>/],
    [{ error: '<b>broken' }, /&lt;b&gt;broken/, /"connect" disabled>/],
    [{ demo: true }, /Uses your claude\.ai sign-in/, /"connect" disabled>/],
  ]) {
    const html = await drawn(more);
    assert.match(html, text);
    assert.match(html, button);
  }
});

test('a server that fails is said in the row', async () => {
  answer = { error: 'made-up failure', status: 500 };
  await openClaudeApp();
  assert.match(element('#claudeAppRow').innerHTML, /made-up failure/);
});
