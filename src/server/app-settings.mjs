// app-settings.json: what the engine's config has no place for.

import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { replaceFile } from '../../engine/src/replace-file.js';
import { DATA_DIR } from './environment.mjs';

const FILE = join(DATA_DIR, 'app-settings.json');

export function createAppSettings() {
  // manual: account id -> priority from before auto order was turned on, put back when it is turned off
  let current = { autoOrder: false, manual: {}, keepAwake: false };
  let saving = Promise.resolve();      // one after the other: they share the .tmp file, and each adds to the one before
  async function write(patch) {
    const next = { ...current, ...patch };
    const tmp = FILE + '.tmp';
    await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
    await replaceFile(tmp, FILE);
    current = next;
  }
  return {
    get current() { return current; },
    async load() {
      try { current = { ...current, ...JSON.parse(await readFile(FILE, 'utf8')) }; } catch { /* none saved yet */ }
    },
    save(patch) {
      const mine = saving.then(() => write(patch));
      saving = mine.catch(() => {});       // told to the one who saves
      return mine;
    },
  };
}
