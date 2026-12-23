// Messages from Telegram that no agent will get, and telling the user so. When the app quits there is no time for that:
// only how many there were, and for which chat, is kept in a file, and they are told at the next start. The text of a
// message is never written down.

import { rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const were = n => `${n} ${n === 1 ? 'message that was' : 'messages that were'} waiting ${n === 1 ? 'was' : 'were'} not sent.`;

/** @param notice (chat, text) => tells the user */
export function createUnsent({ dataDir, notice }) {
  const FILE = join(dataDir, 'telegram-unsent.json');
  const all = new Map();       // chat id -> { id, project, title, n }
  function last() {
    try {
      const list = JSON.parse(readFileSync(FILE, 'utf8'));
      rmSync(FILE);
      return Array.isArray(list) ? list : [];
    } catch {
      return [];               // there were none
    }
  }
  return {
    /** Writing was turned off while they waited. */
    off: (chat, n) => notice(chat, `Writing to agents was turned off, so ${were(n)}`),
    /** The chat was closed in the editor. */
    closed: chat => notice(chat, 'The chat was closed before the agent read this. Send it again.'),
    /** Written at once, as the app is about to end. A negative `n` takes some back. */
    quit({ id, project = '', title = '' }, n) {
      all.set(id, { id, project, title, n: (all.get(id)?.n || 0) + n });
      const list = [...all.values()].filter(x => x.n > 0);
      try {
        if (list.length) writeFileSync(FILE, JSON.stringify(list), { mode: 0o600 });
        else rmSync(FILE, { force: true });
      } catch (e) {
        console.error(`Telegram: ${e.message}`);      // the app still has to end what it started
      }
    },
    /** Those of the last time, once. */
    tell() {
      for (const { n, ...chat } of last()) notice(chat, `Agent Pool was closed, so ${were(n)} Send ${n === 1 ? 'it' : 'them'} again.`);
    },
  };
}
