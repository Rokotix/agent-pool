// The chats that are open in an editor and can be written to there: the app's side of route-wrapper.mjs.
//
// A socket file rather than a port: only this user can open it, and it cannot be taken over while the app is
// off. Whoever could write to it could make Claude Code act.

import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { chmod, copyFile, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CAN_ROUTE = process.platform !== 'win32';   // the extension starts the wrapper without a shell, so Windows would need an .exe
const q = s => `'${String(s).replace(/'/g, "'\\''")}'`;

/** Writes the program for claudeCode.claudeProcessWrapper and returns its path. Whatever is missing later, Claude Code still starts. */
export async function installWrapper({ dir, sock }) {
  const js = join(dir, 'route-wrapper.mjs'), sh = join(dir, 'claude-in-editor.sh');
  await copyFile(join(dirname(fileURLToPath(import.meta.url)), 'route-wrapper.mjs'), js + '.tmp');
  await rename(js + '.tmp', js);
  await writeFile(sh + '.tmp', `#!/bin/sh
# Written by Agent Pool (Settings > Telegram > Send messages to agents): lets messages from Telegram into the
# chat that is open in the editor. Set as claudeCode.claudeProcessWrapper; without Agent Pool it only starts Claude Code.
case " $* " in *" --input-format stream-json "*) ;; *) exec "$@" ;; esac
[ -x ${q(process.execPath)} ] && [ -f ${q(js)} ] || exec "$@"
ELECTRON_RUN_AS_NODE=1 exec ${q(process.execPath)} ${q(js)} ${q(sock)} "$@"
`);
  await chmod(sh + '.tmp', 0o700);
  await rename(sh + '.tmp', sh);
  return sh;
}

/**
 * @param before (session) => Promise: resolves when the chat may be opened in the editor
 * @param moved  (): something was said in an open chat
 * @param ended  (session, again): a turn was over; again() says whether the next one has begun since
 * @param closed (session): it is not open there any more
 */
export function createRoutes({ sock, before, moved, ended, closed }) {
  const links = new Set();     // { session, write, acks }
  const sends = new Map();     // key of a message without an answer yet -> its link
  const launch = randomUUID();
  let server = null, n = 0, models = null;     // models: as Claude Code last listed them
  /** Never the same twice: a program in the editor outlives the app. */
  const nextKey = () => `${launch}-${++n}`;
  const keep = (l, m) => { if (Array.isArray(m.models)) models = l.models = m.models; if (m.model) l.model = m.model; };
  const find = id => [...links].reverse().find(l => l.session === id);

  const gone = id => { if (id && !find(id)) closed?.(id); };

  function take(s) {
    const l = { session: null, turn: 0, acks: new Map(), write: o => s.write(JSON.stringify(o) + '\n') };
    let buf = '';
    s.setEncoding('utf8');
    s.on('data', d => {
      buf += d; const ls = buf.split('\n'); buf = ls.pop();
      for (const x of ls) {
        let m; try { m = JSON.parse(x) || {}; } catch { continue; }
        if (m.hello) {
          l.session = m.session || null; l.turns = !!m.turns; links.add(l); keep(l, m);
          if (m.starting) Promise.resolve(l.session && before(l.session)).catch(() => {}).then(() => l.write({ go: 1 }));
        } else if (m.models) keep(l, m);
        else if (m.begun) l.turn++;
        else if (m.moved) {
          const turn = l.turn;
          moved?.();
          if (m.ended && l.session) ended?.(l.session, () => l.turn !== turn);
        }
        else if (m.session) l.session = m.session;
        else if (m.ack) { if (m.model) l.model = m.model; l.acks.get(m.ack)?.(m); l.acks.delete(m.ack); }
        else if (m.model) l.model = m.model;
      }
    });
    s.on('error', () => {});
    s.on('close', () => { links.delete(l); for (const f of l.acks.values()) f(null); gone(l.session); });
  }

  return {
    async listen() {
      if (server || !CAN_ROUTE) return;
      if (Buffer.byteLength(sock) > 100) throw new Error('The data folder has too long a path for messages into open chats.');
      await mkdir(dirname(sock), { recursive: true });
      await rm(sock, { force: true });
      const s = createServer(take), was = process.umask(0o177);
      try { await new Promise((ok, no) => { s.once('error', no); s.listen(sock, ok); }); } finally { process.umask(was); }
      s.on('error', () => {});
      server = s;
    },
    has: id => !!find(id),
    /** Puts a message into the open chat. Resolves with { busy, turns }: whether the agent was at work, and its turns are reported. */
    send(id, { text, images = [] }) {
      const l = find(id), k = nextKey();
      const content = [...images.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.type, data: i.data } })), ...(text ? [{ type: 'text', text }] : [])];
      return new Promise((ok, no) => {
        const fail = m => {
          clearTimeout(t);
          l?.acks.delete(k);
          sends.delete(k);
          no(new Error(m?.error || 'the editor did not take it. Reload its window and send this again.'));
        };
        // It may wait for a run in the background to end. Given up, it must not arrive after all.
        const t = setTimeout(() => {
          l?.write({ drop: k });
          fail();
        }, 70_000);
        if (!l) return fail();
        l.acks.set(k, m => {
          if (!m || m.error) return fail(m);
          clearTimeout(t);
          sends.delete(k);
          ok({ busy: !!m.busy, turns: l.turns });
        });
        sends.set(k, l);
        l.write({ send: k, content });
      });
    },
    /** { models: [{ value, id, name, about }], model }; models null when none were ever listed. */
    models: id => ({ models: find(id)?.models || models, model: find(id)?.model || null }),
    /** Changes the model of the open chat, from its next step on. */
    setModel(id, value) {
      const l = find(id), k = nextKey();
      return new Promise((ok, no) => {
        const fail = m => { clearTimeout(t); l?.acks.delete(k); no(new Error(m?.error || 'the editor did not take it. Reload its window and try again.')); };
        const t = setTimeout(fail, 15_000);
        if (!l) return fail();
        l.acks.set(k, m => { clearTimeout(t); if (m?.model) ok(m.model); else fail(m); });
        l.write({ setModel: value, n: k });
      });
    },
    /**
     * How the open chat is set: { effort, ultracode, ultracodeOk, mode }, after `change` ({ effortLevel, ultracode, mode },
     * any of them) when given. Without a change it is null when the chat does not say.
     */
    state(id, change) {
      const l = find(id), k = nextKey();
      return new Promise((ok, no) => {
        const fail = m => { clearTimeout(t); l?.acks.delete(k); if (!change) return ok(null); no(new Error(m?.error || 'the editor did not take it. Reload its window and try again.')); };
        const t = setTimeout(fail, change ? 15_000 : 2000);
        if (!l) return fail();
        l.acks.set(k, m => { clearTimeout(t); if (m?.state) ok(m.state); else fail(m); });
        l.write({ state: change || {}, n: k });
      });
    },
    /** Takes back every message Claude Code does not have yet, or those for one chat: each is refused with `why`. */
    withdraw(why, id) { for (const [k, l] of sends) if (!id || l.session === id) l.write({ drop: k, why }); },
    interrupt(id) { const l = find(id); l?.write({ interrupt: 1 }); return !!l; },
    close() { server?.close(); server = null; for (const l of links) l.write({ bye: 1 }); },
  };
}
