// What the page's modules set on their elements, run in Node with a stand-in that only holds the values.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const elements = new Map();
function element(selector) {
  if (!elements.has(selector)) {
    elements.set(selector, {
      hidden: false, disabled: false, value: '', textContent: '', dataset: {}, style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener() {}, insertAdjacentHTML() {}, focus() {},
    });
  }
  return elements.get(selector);
}
globalThis.document = { querySelector: element, querySelectorAll: () => [], addEventListener() {} };
globalThis.TOKEN = 'made-up';
globalThis.localStorage = { getItem: () => null, setItem() {} };
// No server: the overview never arrives, and no command can be started.
globalThis.fetch = path => (path === '/api/run'
  ? Promise.resolve(new Response('{"error":"made-up failure"}', { status: 500 }))
  : new Promise(() => {}));

await import('../src/ui/js/accounts/add-account.mjs');
await import('../src/ui/js/settings/settings-page.mjs');

const click = selector => element(selector).onclick();
const choose = kind => element('#kinds').onclick({ target: { closest: () => ({ dataset: { k: kind } }) } });
const settled = () => new Promise(resolve => setTimeout(resolve, 100));

test('"Try again" works after an unfilled form was left with Back', async () => {
  for (const form of ['api', 'longlived']) {
    for (const way of ['oauth', 'codex', 'token']) {
      click('#btnAdd');
      choose(form);
      assert.equal(element('#wzNext').disabled, true, `${form} is empty`);
      click('#wzBack');
      choose(way);
      await settled();
      const next = element('#wzNext');
      assert.deepEqual([next.textContent, next.hidden, next.disabled], ['Try again', false, false], `${form}, then ${way}`);
      click('#btnCloseDrawer');
    }
  }
});

test('Connect warns that the proxy is off before the first overview', () => {
  element('#connectWarn').hidden = true;   // as the page starts
  element('#settingsTabs').onclick({ target: { closest: () => ({ dataset: { tab: 'connect' } }) } });
  assert.equal(element('#connectWarn').hidden, false);
});
