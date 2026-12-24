// The link to the user's bot: what is kept about it in data/telegram.json (owner-only), and calls of the Bot API.

import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { wholeText } from './telegram-text.mjs';

// send: whether answers are sent at all. all: from every chat but the muted; otherwise from those in
// follow, session id -> when it was turned on.
// ownName: what the bot was called before it took the name of a chat; name: what it is called now.
// prompts, control: answering an agent's prompts and writing to agents from Telegram. On whenever the app starts with a bot.
// current: the chat that what is typed goes to. offset: the next update to take from Telegram.
const EMPTY = {
  token: null, bot: null, chatId: null, chatName: null, send: true, all: true, follow: {}, mute: [], alerts: true, prompts: true,
  control: true, current: null, offset: null, keys: false, ownName: null, name: null, models: {}, efforts: {}, modes: {},
};

export function createLink({ dataDir, api }) {
  const file = join(dataDir, 'telegram.json');
  let saving = Promise.resolve();
  const link = {
    cfg: { ...EMPTY },
    code: null,                     // links the chat that sends it
    wasOff: false,                  // the user had not turned both on, in a version that let them choose
    error: null,                    // shown in the app
    activeSince: Date.now(),        // answers from before the app started or the bot was linked are not sent
    async save(patch) {
      link.cfg = { ...link.cfg, ...patch };
      const run = saving.then(write);
      saving = run.catch(() => {});
      return run;
    },
    /** False when there is nothing to go on with. */
    async load() {
      try {
        const saved = JSON.parse(await readFile(file, 'utf8'));
        // Before 0.2.4 there was no `send`, and nothing was followed until chosen: leave it so.
        const send = saved.send ?? !!(saved.all || Object.keys(saved.follow || {}).length);
        link.cfg = { ...EMPTY, ...saved, send, prompts: true, control: true };
        link.wasOff = !(saved.prompts && saved.control);
        return true;
      } catch { return false; }
    },
    /** Another bot, not linked to a chat yet. */
    renew: (token, bot) => link.save({ ...EMPTY, token, bot }),
    clear() { link.cfg = { ...EMPTY }; },
    async remove() {
      await saving;
      await rm(file, { force: true });
    },
    call,
    fileUrl: path => `${api}/file/bot${link.cfg.token}/${path}`,
  };

  async function write() {
    if (!link.cfg.token) return;             // disconnected meanwhile
    const tmp = `${file}.tmp`;
    await writeFile(tmp, JSON.stringify(link.cfg, null, 2) + '\n', { mode: 0o600 });
    await rename(tmp, file);
  }

  async function call(method, body = {}, { token = link.cfg.token, signal, timeout = 20_000 } = {}) {
    const json = { headers: { 'content-type': 'application/json' }, body: body instanceof FormData ? null : JSON.stringify(body, wholeText) };
    let j;
    try {
      const r = await fetch(`${api}/bot${token}/${method}`, {
        method: 'POST', ...(body instanceof FormData ? { body } : json),
        signal: AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]),
      });
      j = await r.json();
    } catch { throw Object.assign(new Error('Could not reach Telegram.'), { code: 0 }); }   // the cause can hold the URL, so the token
    if (j.ok) return j.result;
    throw Object.assign(new Error(j.description || 'Telegram refused the request.'), {
      code: j.error_code, retryAfter: j.parameters?.retry_after,
    });
  }
  return link;
}
