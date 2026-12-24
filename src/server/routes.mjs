// The chats that are open in an editor and can be written to there: the app's side of route-wrapper.mjs.
// Where they find each other: editor-door.mjs.

import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { createDoor } from './editor-door.mjs';

/**
 * @param before (session) => Promise: resolves when the chat may be opened in the editor
 * @param moved  (): something was said in an open chat
 * @param ended  (session, again): a turn was over; again() says whether the next one has begun since
 * @param closed (session): it is not open there any more
 */
export function createRoutes({ sock, before, moved, ended, closed }) {
  const links = new Set();     // { session, write, acks }
  const door = createDoor(sock);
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
        if (m.prove) l.write({ proof: door.prove(String(m.prove).slice(0, 100)) });
        else if (m.hello) {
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
      if (server) return;
      const s = createServer(take);
      await door.open(s);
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
