// Permission prompts and questions of Claude Code, answered from Telegram.
//
// Claude Code calls its PermissionRequest hook when it is about to ask the user something: to run a
// tool, to pick an answer (AskUserQuestion), to accept a plan (ExitPlanMode). The hook is an HTTP
// request to this app, held open until the user answers in Telegram. Its own dialog is open meanwhile and
// the first answer counts. Claude Code does not close the request when that is the dialog's, so the
// transcript tells (settle). No answer from here means Claude Code asks as it always does.
//
// Turning this on adds an entry to ~/.claude/settings.json (a copy is kept first); turning it off
// removes that entry and nothing else. open-chats.mjs has two more.

import { split, tables } from './telegram.mjs';
import { inWords, prose, risks } from './words.mjs';
import { readFile, writeFile, rename, mkdir, realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { OPEN_PATH } from './open-chats.mjs';

export const HOOK_PATH = '/hooks/agent-pool-claude';
const HOLD_S = 3600, SHOWN = 2800, MAX_BODY = 8 * 1024 * 1024;
const settingsPath = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json');
const ours = h => (typeof h?.url === 'string' && h.url.includes(HOOK_PATH)) || (Array.isArray(h?.args) && h.args.some(a => /telegram-open\.(sh|ps1)$/.test(a)));

export const hookEntry = (port, secret) => ({ hooks: [{ type: 'http', url: `http://127.0.0.1:${port}${HOOK_PATH}`, timeout: HOLD_S, headers: { Authorization: `Bearer ${secret}` } }] });

/** Adds, replaces or removes (null) our hooks: { event: entry|null }. The file is copied to backupDir first, if given. */
export async function setHooks(entries, backupDir) {
  let path = settingsPath(), before = null;
  try { path = await realpath(path); before = await readFile(path, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (before == null && !Object.values(entries).some(Boolean)) return;
  let cfg;
  try { cfg = before?.trim() ? JSON.parse(before) : {}; } catch { throw new Error(`${path} is not valid JSON, so it was left alone. Fix it and try again.`); }
  const was = JSON.stringify(cfg);
  for (const [event, entry] of Object.entries(entries)) {
    const rest = (cfg.hooks?.[event] || []).map(g => ({ ...g, hooks: (g.hooks || []).filter(h => !ours(h)) })).filter(g => g.hooks.length);
    if (entry) rest.push(entry);
    if (rest.length) cfg.hooks = { ...cfg.hooks, [event]: rest };
    else if (cfg.hooks) { delete cfg.hooks[event]; if (!Object.keys(cfg.hooks).length) delete cfg.hooks; }
  }
  if (JSON.stringify(cfg) === was) return;
  if (before != null && backupDir) {
    await mkdir(backupDir, { recursive: true, mode: 0o700 });
    await writeFile(join(backupDir, `settings-${new Date().toISOString().replace(/[:.]/g, '-')}.json`), before, { mode: 0o600 });
  } else if (before == null) await mkdir(join(path, '..'), { recursive: true });
  const mode = before == null ? 0o600 : (await stat(path)).mode & 0o777, tmp = `${path}.agent-pool.tmp`;
  await writeFile(tmp, JSON.stringify(cfg, null, 2) + '\n', { mode });
  await rename(tmp, path);
}

/** All of what is asked for, as it is. */
function whole(tool, input) {
  if (typeof input.command === 'string') return input.command;
  if (tool === 'Edit') return `${input.file_path}\n\nBefore:\n${input.old_string ?? ''}\n\nAfter:\n${input.new_string ?? ''}`;
  if (tool === 'Write') return `${input.file_path}\n\n${input.content ?? ''}`;
  return JSON.stringify(input, null, 2);
}

/**
 * The open requests. `ui` sends, edits: ask(text, buttons, chatId) -> message id; edit(id, text, buttons);
 * file(name, text, chatId); say(text, chatId) -> its messages, sent in the background: { id, dropped, trying }.
 */
export function createPrompts(ui) {
  const open = new Map();        // request id -> prompt
  const byMessage = new Map();   // Telegram message id -> { p: prompt, q: number of the question in it }
  const stale = new Set();       // ids of messages that were sent again, to be deleted

  function finish(p, decision, note) {
    if (!open.delete(p.id)) return;
    for (const [m, x] of byMessage) if (x.p === p) byMessage.delete(m);
    p.note = note;
    p.resolve(decision ? { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } } : null);
    if (p.message) close(p, note);
  }
  /** Takes the buttons off the message of a request, and off older ones that /clear could not delete. */
  function close(p, note) {
    const ids = [p.message, ...p.older.splice(0)];
    return Promise.all(ids.map(id => ui.edit(id, `${p.text}\n\n${note}`, []).catch(() => {})));
  }
  /**
   * Sends what p.view() says now. One at a time for a request, so that only one message of it is open.
   * note: what became of the message before. top: send all of it again, if any of it is not after this message.
   */
  function show(p, { note, top } = {}) {
    const run = p.turn.then(async () => {
      if (!open.has(p.id) || (top && (p.shown !== p.q || ![p.message, ...p.plan.map(m => m.id)].some(id => id && id <= top)))) return;
      if (note) await close(p, note);
      if (!open.has(p.id)) return;
      const q = p.q, { before, text, buttons } = p.view();
      if (before && !top) p.plan = ui.say(before, p.chat) || [];
      if (top) await planAgain(p, before, top);
      const message = await ui.ask(text, buttons, p.chat);
      if (top) await replaced(p);
      Object.assign(p, { message, text, shown: q });
      if (!open.has(p.id)) return void close(p, p.note);      // answered while it was being sent
      byMessage.set(message, { p, q });
      const ticked = p.q === q && p.view().buttons;
      if (ticked && JSON.stringify(ticked) !== JSON.stringify(buttons)) ui.edit(message, text, ticked).catch(() => {});
    });
    p.turn = run.catch(() => {});
    return run;
  }
  /** Sends the plan again. Tried again for the same /clear, it goes on where it stopped. */
  async function planAgain(p, before, top) {
    if (p.resent?.top !== top) p.resent = { top, plan: [] };
    for (const part of split(before || '').slice(p.resent.plan.length)) p.resent.plan.push({ id: await ui.ask(part, [], p.chat) });
  }
  /** All of the request is there again: what there was of it before can go, also what is still on its way. */
  async function replaced(p) {
    for (const m of p.plan) {
      m.dropped = true;
      await m.trying?.catch(() => {});
      if (m.id) stale.add(m.id);
    }
    stale.add(p.message);
    p.older.push(p.message);
    p.plan = p.resent.plan;
  }
  const qButtons = (p, q) => [
    ...q.options.map((o, i) => [{ text: `${p.picked.has(i) ? '[x] ' : ''}${o.label}`.slice(0, 100), callback_data: `q:${p.id}:${p.q}:${i}` }]),
    ...(q.multiSelect ? [[{ text: 'Done', callback_data: `q:${p.id}:${p.q}:done` }]] : []),
  ];
  function questionView(p) {
    const q = p.questions[p.q];
    const list = q.options.map(o => `• **${String(o.label).replace(/\*/g, '')}**${o.description ? `: ${prose(o.description)}` : ''}`).join('\n');
    const text = [
      `**${p.label}**\n${p.questions.length > 1 ? `Question ${p.q + 1} of ${p.questions.length}` : 'Question'}`, prose(q.question), list,
      q.multiSelect ? 'Tap one or more, then Done. Or type your own answer.' : 'Tap an answer, or type your own.',
    ].join('\n\n').slice(0, 3900);
    return { text, buttons: qButtons(p, q) };
  }
  function askQuestion(p, note) {
    p.picked = new Set();
    return show(p, { note });
  }
  function answered(p, value) {
    p.answers[p.questions[p.q].question] = value;
    if (++p.q < p.questions.length) return void askQuestion(p, `Answered: ${value}`).catch(() => finish(p, null, 'Answer on the computer.'));
    finish(p, { behavior: 'allow', updatedInput: { ...p.input, answers: p.answers } }, `Answered: ${value}`);
  }

  return {
    /** Resolves with the hook's answer; null leaves the question to the computer. `signal` aborts when it was answered there. */
    ask({ session, tool, input, label, chat, signal }) {
      return new Promise(resolve => {
        const p = { id: randomBytes(5).toString('hex'), session, tool, input: input || {}, label, chat, resolve, at: Date.now(), q: 0, older: [], plan: [], turn: Promise.resolve() };
        open.set(p.id, p);
        signal?.addEventListener('abort', () => finish(p, null, 'No longer waiting.'), { once: true });
        let sent;
        if (tool === 'AskUserQuestion' && Array.isArray(p.input.questions) && p.input.questions.length) {
          Object.assign(p, { questions: p.input.questions.map(q => ({ ...q, options: Array.isArray(q.options) ? q.options : [] })), answers: {}, view: () => questionView(p) });
          sent = askQuestion(p);
        } else {
          const ends = 'Reply to this with text to refuse and say what to do instead.';
          let text, before;
          if (tool === 'ExitPlanMode') {
            const plan = tables(prose(String(p.input.plan || '')));
            if (plan.length > SHOWN) before = `**${label}**\n\n${plan}`;
            text = `**${label}**\n${plan.length > SHOWN ? 'Do you accept the plan above?' : `Do you accept this plan?\n\n${plan}`}\n\n${ends}`;
          } else {
            const uses = risks(p.input.command), unknown = p.input.command ? '\nTap Details to see the exact command.' : '';
            text = `**${label}**\nAsks to: ${inWords(tool, p.input)}${uses.length ? `\nIt uses ${uses.join(', ')}.` : unknown}\n\n${ends}`;
          }
          const buttons = [[{ text: 'Accept', callback_data: `p:${p.id}:a` }, { text: 'Refuse', callback_data: `p:${p.id}:d` }],
            ...(tool === 'ExitPlanMode' ? [] : [[{ text: 'Details', callback_data: `p:${p.id}:v` }]])];
          p.view = () => ({ before, text, buttons });
          sent = show(p);
        }
        sent.catch(() => finish(p, null, ''));    // Telegram cannot be reached: ask on the computer only
      });
    },
    /** Before the messages up to `top` are deleted: asks again below what still waits. Throws when that fails; then none may be deleted.
     *  Returns the ids after `top` that are to be deleted too: a copy that an earlier /clear sent, or was sending. */
    async askAgain(top) {
      for (const p of [...open.values()]) await show(p, { top });
      return [...stale].filter(id => id > top);
    },
    /** @param gone (id) => whether that message was deleted */
    deleted(gone) {
      for (const id of stale) if (gone(id)) stale.delete(id);
      for (const p of open.values()) p.older = p.older.filter(id => !gone(id));
    },
    /** A button press. Returns the short notice shown in Telegram. */
    press(data) {
      const [kind, id, a, b] = data.split(':'), p = open.get(id);
      if (!p) return 'This is no longer waiting for an answer.';
      if (kind === 'p') {
        if (a === 'a') finish(p, { behavior: 'allow', ...(p.tool === 'ExitPlanMode' ? { updatedInput: p.input } : {}) }, 'Accepted.');
        else if (a === 'd') finish(p, { behavior: 'deny', message: 'The user refused this from Telegram.' }, 'Refused.');
        else if (a === 'v') {
          // Exactly what will be done, for who wants to see it: the words above are the agent's own.
          const all = whole(p.tool, p.input);
          if (all.length <= SHOWN) ui.say(`\`\`\`fold\n${all.replace(/```/g, "'''")}\n\`\`\``, p.chat);
          else ui.file('details.txt', all, p.chat).catch(() => {});
        }
        return '';
      }
      if (Number(a) !== p.q) return '';           // a button of an earlier question
      const q = p.questions[p.q];
      if (b === 'done') { if (!p.picked.size) return 'Choose at least one.'; answered(p, [...p.picked].sort().map(i => q.options[i].label).join(', ')); return ''; }
      if (!q.options[b]) return '';
      if (!q.multiSelect) { answered(p, q.options[b].label); return ''; }
      const i = Number(b); if (!p.picked.delete(i)) p.picked.add(i);
      if (p.shown === p.q) ui.edit(p.message, p.text, qButtons(p, q)).catch(() => {});
      return '';
    },
    /** A text reply to a prompt's message. False when it was not one. */
    reply(messageId, text) {
      const { p, q } = byMessage.get(messageId) || {};
      if (!p) return false;
      if (q !== p.q) ui.say('That question is answered already, so nothing was changed. Answer the newest one.', p.chat);
      else if (p.questions) answered(p, text);
      else finish(p, { behavior: 'deny', message: `The user refused this and says: ${text}` }, `Refused: ${text.slice(0, 200)}`);
      return true;
    },
    /** Text typed in a chat that waits for an answer to a question. False when it does not. */
    typed(session, text) {
      const p = [...open.values()].findLast(x => x.session === session && x.questions && x.message);
      if (!p) return false;
      if (p.shown === p.q) answered(p, text);
      else ui.say('That came before the next question was shown, so it was not used. Answer it below.', p.chat);
      return true;
    },
    /** The transcript shows this call is over: it was answered on the computer (or here, and is gone already). */
    settle(session, tool, input) {
      const same = [...open.values()].filter(p => p.session === session && p.tool === tool);
      const p = same.find(x => JSON.stringify(x.input) === JSON.stringify(input)) || (/^(AskUserQuestion|ExitPlanMode)$/.test(tool) ? same[0] : null);
      if (p) finish(p, null, 'Answered on the computer.');
    },
    /** The turn is over, so nothing in this chat waits any more. */
    settleAll(session, at) { for (const p of [...open.values()]) if (p.session === session && p.at < at) finish(p, null, 'No longer waiting.'); },
    /** Whether the chat is waiting for the user. */
    asks: session => [...open.values()].some(p => p.session === session),
    closeAll() {
      stale.clear();        // another bot has other messages with these ids
      for (const p of [...open.values()]) finish(p, null, 'No longer waiting here. Answer on the computer.');
    },
  };
}

/** Receives the hooks on their own port, so the address in Claude Code's settings stays the same between launches. */
export async function hookServer({ port, secret, onAsk, onOpen }) {
  const want = Buffer.from(`Bearer ${secret}`);
  const server = createServer((req, res) => {
    const got = Buffer.from(String(req.headers.authorization || ''));
    const no = code => { res.writeHead(code); res.end(); };
    if (got.length !== want.length || !timingSafeEqual(got, want)) return no(401);
    if (req.method !== 'POST' || ![HOOK_PATH, OPEN_PATH].includes(req.url)) return no(404);
    const parts = []; let size = 0;
    req.on('data', d => { if ((size += d.length) > MAX_BODY) req.destroy(); else parts.push(d); });
    req.on('error', () => {});
    req.on('end', async () => {
      if (req.url === OPEN_PATH) {
        try { await onOpen(String(JSON.parse(Buffer.concat(parts).toString('utf8')).session_id || ''), req.headers['x-pid']); } catch { /* not ours */ }
        return no(204);
      }
      const gone = new AbortController();
      res.on('close', () => { if (!res.writableFinished) gone.abort(); });
      let out = null;
      try { out = await onAsk(JSON.parse(Buffer.concat(parts).toString('utf8')), gone.signal); } catch { /* asked on the computer */ }
      if (gone.signal.aborted) return;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(out ? JSON.stringify(out) : '');
    });
  }).on('error', () => {});      // a connection that could not be taken
  const listen = p => new Promise((ok, fail) => { server.once('error', fail); server.listen(p, '127.0.0.1', () => { server.off('error', fail); ok(); }); });
  await listen(port || 0).catch(e => { if (!port || e.code !== 'EADDRINUSE') throw e; return listen(0); });
  return { port: server.address().port, close() { server.close(); server.closeAllConnections(); } };
}
