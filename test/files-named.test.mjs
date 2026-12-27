// Which files an answer names are offered to be sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { filesIn } from '../src/server/telegram.mjs';
import { throwawayFolder } from './support/cleanup.mjs';

function project() {
  const dir = throwawayFolder();
  for (const name of ['README.md', 'docs/screens.png', 'src/server/ide.mjs']) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), 'made up');
  }
  return dir;
}

test('documents and pictures that exist are offered once, source code and links are not', () => {
  const dir = project();
  const answer = 'see [r](README.md#L3) and `docs/screens.png`, [w](https://x.y/a.png), [s](src/server/ide.mjs:12), '
    + `[r2](${dir}/README.md:4)`;
  assert.deepEqual(filesIn(answer, dir), [join(dir, 'README.md'), join(dir, 'docs/screens.png')]);
});

test('a file named by its address is offered, and once when its path is there too', () => {
  const dir = project(), file = join(dir, 'README.md');
  assert.deepEqual(filesIn(`[a](${pathToFileURL(file)}) and \`${file}\``, dir), [file]);
});

const windowsOnly = { skip: process.platform !== 'win32' && 'only there' };
test('Windows: the address as VS Code writes it, and other capitals, are the same file', windowsOnly, () => {
  const dir = project(), file = join(dir, 'README.md');
  const address = pathToFileURL(file).href.replace(/^file:\/\/\/(\w):/, (_, drive) => `file:///${drive.toLowerCase()}%3A`);
  assert.deepEqual(filesIn(`[a](${address})`, null).map(f => f.toLowerCase()), [file.toLowerCase()]);
  assert.equal(filesIn(`\`${file}\` [a](${address}) \`${file.toUpperCase()}\``, dir).length, 1);
});

test('a relative name means nothing without the folder of the chat', () => {
  assert.deepEqual(filesIn('`README.md` `nope.pdf` `../../x.md`', null), []);
});

test('a folder is not a file', () => {
  assert.deepEqual(filesIn('[d](docs)', project()), []);
});
