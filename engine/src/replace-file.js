// Agent Pool addition (not in upstream teamclaude): puts a finished file in the place of another, also on Windows.
//
// Windows refuses that while any program has the old file open, if only to read it: another process of the pool, a virus
// scanner, a backup. That is over within milliseconds, so it is tried again for a while.

import { rename } from 'node:fs/promises';

// Less than LOCK_WAIT_MS in config.js: a process that waits longer for the config's lock writes without it.
const TRY_MS = 1500;
const PAUSE_MS = 5;      // short: where the file is read often, only a try in one of the gaps gets through
const IN_USE = new Set(['EPERM', 'EACCES', 'EBUSY']);

/**
 * Renames `from` to `to`, over what is there. Rejects as rename does; then `to` is as it was.
 * @param {string} from @param {string} to
 */
export async function replaceFile(from, to) {
  const end = Date.now() + TRY_MS;
  for (;;) {
    try {
      return await rename(from, to);
    } catch (err) {
      const { code = '' } = /** @type {NodeJS.ErrnoException} */ (err);
      if (process.platform !== 'win32' || !IN_USE.has(code) || Date.now() + PAUSE_MS > end) throw err;
    }
    await new Promise(done => { setTimeout(done, PAUSE_MS); });
  }
}
