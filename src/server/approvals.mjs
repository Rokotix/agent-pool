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

import { readFile, writeFile, rename, mkdir, realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { OPEN_PATH } from './open-chats.mjs';

export const HOOK_PATH = '/hooks/agent-pool-claude';
const HOLD_S = 3600, SHOWN = 3000, MAX_FULL = 18_000, MAX_BODY = 8 * 1024 * 1024;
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

/** What the user is asked to allow. `whole` is false when it did not fit. */
export function describe(tool, input = {}) {
  let head = tool, body = '';
  if (tool === 'ExitPlanMode') { head = 'Accept this plan?'; body = String(input.plan || ''); }
  else if (typeof input.command === 'string') body = input.command;
  else if (tool === 'Edit') { head = `Edit ${input.file_path}`; body = `- ${input.old_string ?? ''}\n+ ${input.new_string ?? ''}`; }
  else if (tool === 'Write') { head = `Write ${input.file_path}`; body = String(input.content ?? ''); }
  else if (Object.keys(input).length) body = JSON.stringify(input, null, 2);
  return { head, full: body, body: body.slice(0, SHOWN), whole: body.length <= SHOWN, left: Math.max(0, body.length - SHOWN) };
}

/**
 * The open requests. `ui` sends, edits: ask(text, buttons, chatId) -> message id; edit(id, text, buttons).
 */
export function createPrompts(ui) {
  const open = new Map();        // request id -> prompt
  const byMessage = new Map();   // Telegram message id -> prompt

  function finish(p, decision, note) {
    if (!open.delete(p.id)) return;
    for (const [m, x] of byMessage) if (x === p) byMessage.delete(m);
    p.resolve(decision ? { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } } : null);
    if (p.message) ui.edit(p.message, `${p.text}\n\n${note}`, []).catch(() => {});
  }
  async function show(p, text, buttons, note) {
    if (p.message) { byMessage.delete(p.message); await ui.edit(p.message, `${p.text}\n\n${note}`, []).catch(() => {}); }
    p.text = text;
    p.message = await ui.ask(text, buttons, p.chat);
    if (open.has(p.id)) byMessage.set(p.message, p);
    else ui.edit(p.message, `${text}\n\nAnswered on the computer.`, []).catch(() => {});   // while it was being sent
  }
  const qButtons = (p, q) => [
    ...q.options.map((o, i) => [{ text: `${p.picked.has(i) ? '✅ ' : ''}${o.label}`.slice(0, 100), callback_data: `q:${p.id}:${p.q}:${i}` }]),
    ...(q.multiSelect ? [[{ text: 'Done', callback_data: `q:${p.id}:${p.q}:done` }]] : []),
  ];
  function askQuestion(p, note) {
    const q = p.questions[p.q];
    p.picked = new Set();
    const list = q.options.map(o => `• **${String(o.label).replace(/\*/g, '')}**${o.description ? `: ${o.description}` : ''}`).join('\n');
    return show(p, `❓ **${p.label}**\n\n${q.question}\n\n${list}\n\nTap an answer, or reply with your own.`.slice(0, 3900), qButtons(p, q), note);
  }
  function answered(p, value) {
    p.answers[p.questions[p.q].question] = value;
    if (++p.q < p.questions.length) return askQuestion(p, `✅ ${value}`);
    finish(p, { behavior: 'allow', updatedInput: { ...p.input, answers: p.answers } }, `✅ ${value}`);
  }

  return {
    /** Resolves with the hook's answer; null leaves the question to the computer. `signal` aborts when it was answered there. */
    ask({ session, tool, input, label, chat, signal }) {
      return new Promise(resolve => {
        const p = { id: randomBytes(5).toString('hex'), session, tool, input: input || {}, label, chat, resolve, at: Date.now() };
        open.set(p.id, p);
        signal?.addEventListener('abort', () => finish(p, null, 'No longer waiting.'), { once: true });
        let sent;
        if (tool === 'AskUserQuestion' && Array.isArray(p.input.questions) && p.input.questions.length) {
          Object.assign(p, { questions: p.input.questions.map(q => ({ ...q, options: Array.isArray(q.options) ? q.options : [] })), q: 0, answers: {} });
          sent = askQuestion(p);
        } else {
          const d = describe(tool, p.input), plan = tool === 'ExitPlanMode';
          // Too long for one message: all of it goes ahead of the question.
          if (!d.whole && d.full.length <= MAX_FULL) {
            ui.say(`**${label}**\n\n${plan ? d.full : '```\n' + d.full.replace(/```/g, "'''") + '\n```'}`, chat);
            Object.assign(d, { whole: true, body: plan ? 'The plan is in the messages above.' : 'The full text is in the messages above.' });
          }
          // Nobody should allow what they cannot see. File contents are the exception: the path is shown.
          p.canAllow = d.whole || tool === 'Write' || tool === 'Edit';
          const text = `🔐 **${label}**\n${plan ? d.head : `Wants to use: ${d.head}`}\n\n${plan ? d.body : d.body && '```\n' + d.body.replace(/```/g, "'''") + '\n```'}${d.whole ? '' : `\n… ${d.left} more characters not shown.${p.canAllow ? '' : ' Allow this one on the computer.'}`}\n\nReply with text to refuse and say what to do instead.`;
          sent = show(p, text, [[...(p.canAllow ? [{ text: '✅ Allow once', callback_data: `p:${p.id}:a` }] : []), { text: '❌ Refuse', callback_data: `p:${p.id}:d` }]]);
        }
        sent.catch(() => finish(p, null, ''));    // Telegram cannot be reached: ask on the computer only
      });
    },
    /** A button press. Returns the short notice shown in Telegram. */
    press(data) {
      const [kind, id, a, b] = data.split(':'), p = open.get(id);
      if (!p) return 'This is no longer waiting for an answer.';
      if (kind === 'p') {
        if (a === 'a' && p.canAllow) finish(p, { behavior: 'allow', ...(p.tool === 'ExitPlanMode' ? { updatedInput: p.input } : {}) }, '✅ Allowed');
        else if (a === 'd') finish(p, { behavior: 'deny', message: 'The user refused this from Telegram.' }, '❌ Refused');
        return '';
      }
      if (Number(a) !== p.q) return '';           // a button of an earlier question
      const q = p.questions[p.q];
      if (b === 'done') { if (!p.picked.size) return 'Choose at least one.'; answered(p, [...p.picked].sort().map(i => q.options[i].label).join(', ')); return ''; }
      if (!q.options[b]) return '';
      if (!q.multiSelect) { answered(p, q.options[b].label); return ''; }
      const i = Number(b); if (!p.picked.delete(i)) p.picked.add(i);
      ui.edit(p.message, p.text, qButtons(p, q)).catch(() => {});
      return '';
    },
    /** A text reply to a prompt's message. False when it was not one. */
    reply(messageId, text) {
      const p = byMessage.get(messageId); if (!p) return false;
      if (p.questions) answered(p, text);
      else finish(p, { behavior: 'deny', message: `The user refused this and says: ${text}` }, `❌ Refused: ${text.slice(0, 200)}`);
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
    closeAll() { for (const p of [...open.values()]) finish(p, null, 'No longer waiting here. Answer on the computer.'); },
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
  });
  const listen = p => new Promise((ok, fail) => { server.once('error', fail); server.listen(p, '127.0.0.1', () => { server.off('error', fail); ok(); }); });
  await listen(port || 0).catch(e => { if (!port || e.code !== 'EADDRINUSE') throw e; return listen(0); });
  return { port: server.address().port, close() { server.close(); server.closeAllConnections(); } };
}
