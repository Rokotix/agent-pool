// Telegram: sends the answers of the chats the user follows to their own bot, their steps and quota
// alerts if wanted. Two further things are off until the user turns them on in the app, never from
// Telegram: answering an agent's prompts (approvals.mjs) and sending messages to agents (runner.mjs).
//
// The user makes a bot with @BotFather and pastes its token. The app then shows a link with a one-time
// code; the private chat that opens the bot through it is the only one the bot ever talks to. The bot
// polls Telegram, so nothing on this machine is opened to the internet.
//
// data/telegram.json (owner-only) holds the token, the linked chat and what is followed.

import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { createPrompts } from './approvals.mjs';
import { createClear } from './telegram-clear.mjs';
import { createSent } from './telegram-sent.mjs';
import { createUnlinked } from './telegram-unlinked.mjs';
import { createUpdates } from './telegram-updates.mjs';
import { createQuota, QUOTA_COMMANDS } from './telegram-quota.mjs';
import { prose } from './words.mjs';
import { POOL_COMMANDS, createPoolPanel } from './telegram-pool.mjs';

const API = process.env.AP_TELEGRAM_API || 'https://api.telegram.org';
const PART = 3500, MAX_PARTS = 6, MAX_QUEUE = 100, MAX_FOLLOWED = 200, MAX_MESSAGES = 1000;
const STALE_S = 300;                      // a command older than this was sent while the app was off
const PAGE = 3;                           // turns shown of a chat at a time
const IMAGE = /^image\/(png|jpeg|gif|webp)$/, MAX_IMAGE = 3_700_000;   // the API takes 5 MB, as base64
const STEP_LINES = 12, STEP_EVERY = 5000;
const COMMANDS = [['chats', 'Open a chat'], ['exit', 'Leave the chat that is open here'], ['model', 'Change the model and effort of this chat'], ['mode', 'Choose what the agent may do without asking'],
  ['stop', 'Stop the work of the agent in the chat that is open here'], ['clear', 'Empty only this window; the chat with the agent goes on'],
  ...QUOTA_COMMANDS, ...POOL_COMMANDS];
const keyOf = id => createHash('sha256').update(id).digest('hex').slice(0, 12);   // buttons carry 64 bytes at most
const wait = (ms, signal) => new Promise(r => {
  const t = setTimeout(r, ms); signal?.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
});

/** Several messages as one. */
export const joined = list => ({ text: list.map(m => m.text).filter(Boolean).join('\n\n'), images: list.flatMap(m => m.images || []) });

// ── text ──
const escHtml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function inline(s) {
  // Code is set aside first, so that nothing in it is taken for formatting, and put back as plain words.
  const code = [], bold = t => `<b>${t.replace(/\*\*/g, '')}</b>`;
  return escHtml(s.replace(/\0/g, '').replace(/`([^`\n]+)`/g, (_, t) => `\0${code.push(t) - 1}\0`))
    .replace(/\[([^\]\n]+)\]\(([^\s()"]+(?:\([^\s()"]*\)[^\s()"]*)*)\)/g, (_, t, to) => /^https?:\/\//.test(to) ? `<a href="${to}">${t}</a>` : t)   // a file: Telegram cannot open it
    .replace(/^#{1,6}\s+(.+)$/gm, (_, t) => bold(t))
    .replace(/\*\*([^*\n]+)\*\*/g, (_, t) => bold(t))
    .replace(/^([ \t]*)[-*+] (?=\S)/gm, '$1• ')
    .replace(/^ {0,3}([-*_])( ?\1){2,}[ \t]*$/gm, '')
    .replace(/(?:^&gt; ?.*(?:\n|$))+/gm, q => `<blockquote>${q.replace(/^&gt; ?/gm, '').trimEnd()}</blockquote>${q.endsWith('\n') ? '\n' : ''}`)
    .replace(/\0(\d+)\0/g, (_, n) => escHtml(code[n]));
}
/** The Markdown agents write, as Telegram's HTML. */
export function toHtml(md) {
  // Two are ours: "fold", what the user asked to see of a request, a few lines that open with a tap; "said", what they typed.
  return md.split(/^(```(?:fold|said)\n[\s\S]*?\n```)$/m).map((p, i) => i % 2 ? `<blockquote${p.startsWith('```fold') ? ' expandable' : ''}>${escHtml(p.slice(8, -4))}</blockquote>` : inline(prose(p) === p.trim() ? p : prose(p))).join('');
}
/** Telegram has no tables: each row becomes a point, its other cells under it with the names of their columns. */
export function tables(md) {
  const cells = l => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
  const out = [], lines = md.split('\n'); let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*```/.test(lines[i])) fence = !fence;
    if (fence || !/^\s*\|.*\|\s*$/.test(lines[i]) || !/^\s*\|(\s*:?-+:?\s*\|)+\s*$/.test(lines[i + 1] || '')) { out.push(lines[i]); continue; }
    const head = cells(lines[i]);
    for (i += 2; i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]); i++) {
      const [first, ...rest] = cells(lines[i]);
      out.push(`• **${first.replace(/\*\*/g, '')}**`, ...rest.map((c, k) => c && `   ${head[k + 1] ? head[k + 1].replace(/\*\*/g, '') + ': ' : ''}${c}`).filter(Boolean));
    }
    i--;
  }
  return out.join('\n');
}
const PHOTO = /\.(png|jpe?g|webp)$/i, DOCUMENT = /\.(png|jpe?g|webp|gif|svg|pdf|docx?|xlsx?|pptx?|csv|md|txt|html?|zip|mp[34]|mov|wav)$/i;
/** The documents and pictures an answer names that are on this computer: at most three. Source code is not offered. */
export function filesIn(md, folder) {
  const names = [...md.matchAll(/\]\(<?((?:[^()\n<>]|\([^()\n]*\))+)>?\)|`([^`\n]+)`/g)].map(m => m[1] ?? m[2]), out = [];
  for (let n of names) {
    n = n.trim().replace(/^file:\/\//, '').replace(/#.*$/, '').replace(/:\d+(-\d+)?$/, '');
    if (/^[a-z][a-z+.-]+:/i.test(n)) continue;               // an address, not a file
    try { n = decodeURIComponent(n); } catch { /* as it is */ }
    if (n.startsWith('~/')) n = join(homedir(), n.slice(2));
    if (!DOCUMENT.test(n) || (!isAbsolute(n) && !folder)) continue;
    const file = isAbsolute(n) ? n : resolve(folder, n);
    try { const s = statSync(file); if (!s.isFile() || !s.size || s.size > 50e6) continue; } catch { continue; }
    if (!out.includes(file)) out.push(file);
  }
  return out.slice(0, 3);
}
/** Splits at line ends, closing and reopening a code block that a cut goes through. */
export function split(text, max = PART) {
  const parts = []; let cur = '', fence = false, open = '';
  const flush = () => { if (cur.trim()) parts.push(fence ? cur + '```' : cur.trimEnd()); cur = fence ? open + '\n' : ''; };
  for (let line of text.split('\n')) {
    for (; line.length > max; line = line.slice(max)) { flush(); cur += line.slice(0, max) + '\n'; }
    if (cur.length + line.length > max) flush();
    cur += line + '\n';
    if (/^\s*```/.test(line)) { fence = !fence; open = line.trim(); }
  }
  fence = false; flush();
  return parts;
}

export function createTelegram({ dataDir, demo = false, overview, getChats, getChat, conversation, sendToAgent, cancelRun, dropWaiting = () => 0, models, setModel, state, folder = () => null, pool }) {
  const FILE = join(dataDir, 'telegram.json');
  // send: whether answers are sent at all. all: from every chat but the muted; otherwise from those in
  // follow, session id -> when it was turned on.
  // ownName: what the bot was called before it took the name of a chat; name: what it is called now.
  // current: the chat that what is typed goes to. offset: the next update to take from Telegram.
  const EMPTY = { token: null, bot: null, chatId: null, chatName: null, send: true, all: true, follow: {}, mute: [], alerts: true, prompts: false, control: false, current: null, offset: null, keys: false, ownName: null, name: null, models: {}, efforts: {}, modes: {} };
  let cfg = { ...EMPTY }, code = null, error = null, abort = null, sending = false;
  let activeSince = Date.now();         // answers from before the app started or the bot was linked are not sent
  const queue = [];
  const held = new Map();               // key -> { chat?, msg, at }: messages waiting for the user to say where or how
  const messages = new Map();           // Telegram message id -> the chat it is about, for replies
  const live = new Map();               // chat id -> its message with the steps of this turn
  let saving = Promise.resolve(), stepsAt = 0;

  async function save(patch) {
    cfg = { ...cfg, ...patch };
    const run = saving.then(async () => {
      if (!cfg.token) return;             // disconnected meanwhile
      const tmp = `${FILE}.tmp`;
      await writeFile(tmp, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
      await rename(tmp, FILE);
    });
    saving = run.catch(() => {});
    return run;
  }

  async function call(method, body = {}, { token = cfg.token, signal, timeout = 20_000 } = {}) {
    let j;
    try {
      const r = await fetch(`${API}/bot${token}/${method}`, {
        method: 'POST', ...(body instanceof FormData ? { body } : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
        signal: AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]),
      });
      j = await r.json();
    } catch { throw Object.assign(new Error('Could not reach Telegram.'), { code: 0 }); }   // the cause can hold the URL, so the token
    if (!j.ok) throw Object.assign(new Error(j.description || 'Telegram refused the request.'), { code: j.error_code, retryAfter: j.parameters?.retry_after });
    return j.result;
  }

  const remember = (m, chat) => {
    if (!m?.message_id || !chat) return;
    messages.set(m.message_id, chat);
    if (messages.size > MAX_MESSAGES) messages.delete(messages.keys().next().value);
  };
  /** Sends or edits a formatted message now, as plain text if Telegram does not take the formatting. */
  async function now(method, text, extra = {}) {
    const base = { chat_id: cfg.chatId, link_preview_options: { is_disabled: true }, ...extra };
    try { return await call(method, { ...base, text: toHtml(text), parse_mode: 'HTML' }); }
    catch (e) { if (e.code !== 400 || /not modified/.test(e.message)) throw e; return call(method, { ...base, text: text.slice(0, 4096) }); }
  }
  const poolPanel = createPoolPanel({ call, chat: () => cfg.chatId, control: () => cfg.control, actions: pool, staleSeconds: STALE_S });
  const prompts = createPrompts({
    say: (text, chat) => split(tables(text)).map(p => push(p, {}, chat)).filter(Boolean),
    async file(name, text, chat) {
      const form = new FormData();
      form.set('chat_id', String(cfg.chatId)); form.set('disable_notification', 'true');
      form.set('document', new Blob([text], { type: 'text/plain' }), name);
      remember(await call('sendDocument', form), chat);
    },
    async ask(text, buttons, chat) {
      const m = await now('sendMessage', text, buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {});
      remember(m, chat);
      return m.message_id;
    },
    edit: (id, text, buttons) => now('editMessageText', text, { message_id: id, reply_markup: { inline_keyboard: buttons } }),
  });

  // ── sending: in order, retried while Telegram cannot be reached ──
  /** @returns the message; `id` is there once Telegram has it, and `delivered` called; `trying`: is sent; `dropped` takes it back */
  function push(text, extra = {}, chat = null) {
    if (!cfg.chatId) return null;
    const m = { text, extra, chat, chatId: cfg.chatId, id: null };
    queue.push(m);
    if (queue.length > MAX_QUEUE) queue.shift();
    pump();
    return m;
  }
  async function pump() {
    if (sending) return;
    sending = true;
    try {
      while (queue.length && cfg.chatId) {
        const m = queue[0], drop = () => { if (queue[0] === m) queue.shift(); };
        if (m.chatId !== cfg.chatId || m.dropped) { drop(); continue; }
        // Every message without buttons of its own brings the ones under the text field, in case they were lost.
        const base = { chat_id: m.chatId, link_preview_options: { is_disabled: true }, ...(m.extra.reply_markup ? {} : menu()), ...m.extra };
        try {
          m.trying = call('sendMessage', m.plain ? { ...base, text: m.text } : { ...base, text: toHtml(m.text), parse_mode: 'HTML' })
            .then(x => {
              m.id = x?.message_id;
              return x;
            });
          const sent = await m.trying;
          remember(sent, m.chat); drop(); error = null;
          m.delivered?.();
        } catch (e) {
          if (e.code === 400 && !m.plain) { m.plain = true; continue; }      // formatting it did not take
          error = e.code === 403 ? 'The bot is blocked in Telegram. Unblock it to get messages.' : e.message;
          if (e.code >= 400 && e.code < 500 && e.code !== 429) { drop(); continue; }
          await wait((e.retryAfter || 5) * 1000);
        }
      }
    } finally { sending = false; }
  }

  const quota = createQuota({
    overview, send: push,
    edit: (id, text, buttons) => now('editMessageText', text, { message_id: id, reply_markup: { inline_keyboard: buttons } }),
  });

  const label = c => [c.project, c.title].filter(Boolean).join(' · ') || c.id.split('/').pop().slice(0, 8);
  const plainLabel = c => label(c).replace(/[*`\n]/g, '');
  const where = c => c.where;
  const heading = c => `**${plainLabel(c)}**\n${[c.agent, where(c)].filter(Boolean).join(' · ')}`;
  const chosenSince = id => !cfg.send ? null
    : cfg.all ? (cfg.mute.includes(id) ? null : activeSince) : Object.hasOwn(cfg.follow, id) ? Math.max(cfg.follow[id], activeSince) : null;
  // The answer to a message from here is sent, muted or off, and nothing else changes.
  const sent = createSent(), { atWork, works, turnEnded } = sent;
  const followedSince = id => chosenSince(id) ?? sent.since(id);

  // A copy of a chat begins with all of the original's lines, times included: each is reported once.
  const told = new Set();
  function repeated(at, text) {
    const k = `${at}|${keyOf(text)}`;
    if (told.has(k)) return true;
    told.add(k);
    if (told.size > 5000) told.delete(told.values().next().value);
    return false;
  }
  function answer(chat, a) {
    const since = followedSince(chat.id);      // before the turn ends, which takes the mark away
    turnEnded(chat.id, a.at);
    if (!cfg.chatId || since == null || a.at < since || repeated(a.at, a.text)) return;
    prompts.settleAll(chat.id, a.at); live.delete(chat.id);
    show(chat, a.text);
  }
  // What the user types on the computer is shown here too, so that both sides read the same. What they sent from
  // here is on their screen already.
  // A bot cannot write in the user's name: their words stand in a frame, so that they are not taken for the agent's.
  const quote = t => '```said\n' + t.trim().replace(/^```/gm, '') + '\n```';
  function said(chat, u) {
    if (!cfg.chatId) return;
    if (u.stopped) return turnEnded(chat.id, u.at);
    if (u.at > Date.now() - 60_000) works(chat.id, u.at);
    const typed = sent.foreign(chat.id, u.parts, u.at).join('\n'), since = chosenSince(chat.id);
    if (since == null || u.at < since || repeated(u.at, u.text)) return;
    live.delete(chat.id);         // the steps that follow come below it
    if (typed) split(cut(prose(typed), 3000)).forEach((p, k) => push(`${k ? '' : `**You, on the computer**${chat.id === cfg.current ? '' : ` · ${plainLabel(chat)}`}\n`}${quote(p)}`, { disable_notification: true }, chat.id));
  }
  // ── files an answer names: the user gets one by tapping its button, nothing is sent by itself ──
  const offered = new Map();      // key -> { file, chat }
  function offer(file, chat) {
    const k = keyOf(`${chat}|${file}`);
    offered.delete(k); offered.set(k, { file, chat });
    if (offered.size > 200) offered.delete(offered.keys().next().value);
    return k;
  }
  async function sendFile({ file, chat }) {
    const data = await readFile(file), name = basename(file), photo = PHOTO.test(name) && data.length < 10e6;
    const send = as => {
      const form = new FormData();
      form.set('chat_id', String(cfg.chatId)); form.set(as, new Blob([data]), name);
      return call(as === 'photo' ? 'sendPhoto' : 'sendDocument', form, { timeout: 120_000 });
    };
    // Telegram refuses pictures of odd sizes as photos, and takes them as files.
    remember(await (photo ? send('photo').catch(e => { if (e.code !== 400) throw e; return send('document'); }) : send('document')), chat);
  }

  // ── "typing…" while the agent of the open chat is at work ──
  let typingAt = 0;
  setInterval(() => {
    const id = cfg.current, at = atWork.get(id);
    if (!cfg.chatId || !at || Date.now() < typingAt || Date.now() - at > 10 * 60_000 || prompts.asks(id) || followedSince(id) == null) return;
    typingAt = Date.now() + 4000;         // Telegram shows it for five seconds
    call('sendChatAction', { chat_id: cfg.chatId, action: 'typing' }).catch(e => { if (e.retryAfter) typingAt = Date.now() + e.retryAfter * 1000; });
  }, 1000).unref();

  function show(chat, text) {
    const files = chat.remote ? [] : filesIn(text, folder(chat));
    const parts = split(tables(prose(text)));
    const shown = parts.slice(0, MAX_PARTS);
    if (parts.length > MAX_PARTS) shown[MAX_PARTS - 1] += '\n\n… Too long for Telegram. The rest is in the chat itself.';
    // With several agents answering, one tap says which of them the next message is for.
    const write = canWrite(chat) && chat.id !== cfg.current ? [[{ text: 'Write to this chat', callback_data: `w:${keyOf(chat.id)}` }]] : [];
    const rows = [...files.map(f => [{ text: `Get ${basename(f)}`.slice(0, 60), callback_data: `h:${offer(f, chat.id)}` }]), ...write];
    shown.forEach((p, i) => push(i ? p : `${heading(chat)}\n\n${p}`, i === shown.length - 1 && rows.length ? { reply_markup: { inline_keyboard: rows } } : {}, chat.id));
  }

  // One message per turn, edited as the agent goes on, so that many agents do not flood the chat.
  function step(chat, s) {
    const since = followedSince(chat.id), open = s.full && chat.id === cfg.current;
    if (!cfg.chatId || since == null || s.at < since || repeated(s.at, s.text)) return;
    if (s.at > Date.now() - 60_000) works(chat.id, s.at);
    // What the agent writes on the way, in the chat that is open here: a message of its own, whole and at once.
    if (open) {
      const text = prose(s.full).trim();
      if (!text) return;
      live.delete(chat.id);       // the steps that follow come below it
      split(tables(text)).slice(0, MAX_PARTS).forEach(p => push(p, { disable_notification: true }, chat.id));
      return;
    }
    const l = live.get(chat.id) || { lines: [], count: 0, at: 0 };
    l.chat = chat; l.count++; l.dirty = true;
    l.lines = [...l.lines, s.text.replace(/[*`]/g, '').slice(0, 160)].slice(-STEP_LINES);
    live.set(chat.id, l);
  }
  async function flushSteps() {
    if (Date.now() < stepsAt || !cfg.chatId) return;
    const l = [...live.values()].filter(x => x.dirty && !x.busy && Date.now() - x.at >= STEP_EVERY).sort((a, b) => a.at - b.at)[0];
    if (!l) return;
    l.dirty = false; l.busy = true; l.at = Date.now();
    const more = l.count - l.lines.length;
    const text = `Working: ${heading(l.chat)}\n\n${more > 0 ? `… ${more} earlier\n` : ''}${l.lines.map(x => '• ' + x).join('\n')}`;
    try {
      if (l.message) await now('editMessageText', text, { message_id: l.message });
      else { const m = await now('sendMessage', text, { disable_notification: true }); l.message = m.message_id; remember(m, l.chat.id); }
    } catch (e) {
      if (e.retryAfter) stepsAt = Date.now() + e.retryAfter * 1000;
      if (/message to edit not found/i.test(e.message)) { l.message = null; l.dirty = true; }    // deleted: a new one
    }
    l.busy = false;
  }
  setInterval(flushSteps, 1500).unref();

  // ── the bot's side ──
  const followed = id => chosenSince(id) != null;
  const sendingText = () => cfg.send ? '' : 'Answers are not sent here now. Turn that on in Agent Pool: Settings → Telegram.\n\n';
  function chatsMessage() {
    const chats = getChats().slice(0, 30);
    return {
      text: `${sendingText()}${chats.length ? 'Tap a chat to open it.' : 'No chats are running in the pool right now.'}`,
      reply_markup: { inline_keyboard: [
        ...chats.map(c => [{ text: `${label(c).slice(0, 80)} (${[c.agent, where(c), c.id === cfg.current ? 'open here' : ''].filter(Boolean).join(', ')})`, callback_data: `o:${keyOf(c.id)}` }]),
      ] },
    };
  }
  const olderButton = (c, skip, turns) => turns > skip + PAGE ? [{ text: 'Earlier', callback_data: `e:${keyOf(c.id)}:${skip + PAGE}` }] : [];
  const cut = (t, n) => t.length > n ? t.slice(0, n).trimEnd() + ' …' : t;
  const clock = at => new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  const canWrite = c => cfg.control && !c.remote && c.agent === 'Claude';
  const hold = m => {
    const key = randomBytes(5).toString('hex');
    held.set(key, { ...m, at: Date.now() });
    if (held.size > 50) held.delete(held.keys().next().value);
    return key;
  };
  /** Asks about a message that is held. Kept with it, to be asked again when the window is emptied. */
  const askHeld = (key, ...question) => { Object.assign(held.get(key), { question, asked: push(...question) }); };
  const MENU = { chats: 'Chats', exit: 'Exit chat', model: 'Model', mode: 'Mode' };
  /** The buttons under the text field; sent again when what they say changes. */
  const menu = () => ({ reply_markup: { keyboard: [
    [{ text: MENU.chats }, ...(cfg.current ? [{ text: MENU.exit }] : [])],
    ...(cfg.current && cfg.control ? [[{ text: MENU.model }, { text: MENU.mode }]] : []),
  ], resize_keyboard: true, is_persistent: true, ...(placeholder() ? { input_field_placeholder: placeholder() } : {}) } });
  /** Shown in the empty text field: where typing goes. */
  const placeholder = () => { const c = cfg.control && cfg.current && getChat(cfg.current); return c && canWrite(c) ? `To: ${label(c)}`.slice(0, 64) : ''; };
  /** Where the user is writing to, as a line. */
  const writingTo = c => canWrite(c) ? `You are in **${plainLabel(c)}**. Everything you type goes there until you pick another in Chats or tap Exit chat.`
    : c.remote ? 'This chat runs on another device, so it can only be read here.' : c.agent !== 'Claude' ? 'Codex chats can only be read here.'
      : 'Writing to agents is off. Turn it on in Agent Pool: Settings → Telegram.';
  // The bot goes by the name of the chat that is open in it, and by its own again after that. Telegram allows only
  // a few renames in a while; the one that counts is then made when it allows it.
  let naming = null, nameTimer = null;
  function takeName() {
    clearTimeout(nameTimer); nameTimer = null;
    return naming ??= (async () => {
      for (;;) {
        const c = cfg.current && getChat(cfg.current), want = c ? plainLabel(c).slice(0, 64) : cfg.current ? null : cfg.ownName;
        if (!cfg.token || !want || want === (cfg.name ?? cfg.ownName)) return;
        if (cfg.ownName == null) await save({ ownName: (await call('getMyName')).name });
        await call('setMyName', { name: want });
        await save({ name: want });
      }
    })().catch(e => {
      if (!e.retryAfter) return;
      const m = Math.ceil(e.retryAfter / 60);
      push(`Telegram limits how often a bot is renamed, so its name changes in ${m < 90 ? `${m} min` : `${Math.round(m / 60)} h`}.${cfg.current && getChat(cfg.current) ? ` You are in **${plainLabel(getChat(cfg.current))}**.` : ''}`, { disable_notification: true });
      nameTimer = setTimeout(takeName, Math.min(e.retryAfter * 1000 + 1000, 2 ** 31 - 1)); nameTimer.unref?.();
    }).finally(() => { naming = null; });
  }
  async function pick(id) { await save({ current: id }); takeName(); }
  function unanswered(c, talk) {
    const last = c.active && talk?.turns.at(-1);
    return !!last && !last.answer && !last.stopped && !sent.isOver(c.id, last.at);
  }
  const seenAtWork = id => Date.now() - atWork.get(id) < 10 * 60_000;
  const isAtWork = async c => seenAtWork(c.id) || unanswered(c, await conversation(c.id));
  /** Shows a chat as it stands: its last turns, the newest answer in full, and what the agent is doing. */
  async function openChat(c, skip = 0) {
    if (!skip) await pick(c.id);     // also one that can only be read: typing must not go to the chat before it
    const talk = await conversation(c.id) || { turns: [], steps: [] };
    const end = talk.turns.length - skip, page = talk.turns.slice(Math.max(0, end - PAGE), Math.max(0, end));
    push(`${heading(c)}${skip ? ' · earlier' : ''}`, {}, c.id);
    page.forEach((t, i) => {
      const newest = !skip && i === page.length - 1;
      if (t.user) push(`**You** · ${clock(t.at)}\n${quote(cut(prose(t.user), 1000))}`, {}, c.id);
      if (!t.answer) return;
      const parts = split(tables(newest ? prose(t.answer) : cut(prose(t.answer), 1500))), shown = parts.slice(0, MAX_PARTS);
      if (parts.length > MAX_PARTS) shown[MAX_PARTS - 1] += '\n\n… Too long for Telegram. The rest is in the chat itself.';
      shown.forEach((p, k) => push(k ? p : `**${c.agent}**\n${p}`, {}, c.id));
    });
    // Without an answer to the last message the agent is still at it.
    const working = !skip && unanswered(c, talk);
    const status = !page.length ? 'Nothing has been said here yet.' : skip ? 'Earlier messages of this chat.'
      : working ? `Working…${talk.steps.length ? '\n' + talk.steps.map(x => '• ' + x.replace(/[*`]/g, '').slice(0, 160)).join('\n') : ''}` : page.at(-1).stopped ? 'The last turn was stopped.' : 'This is the latest.';
    const older = olderButton(c, skip, talk.turns.length);
    push(skip ? status : `${status}\n\n${writingTo(c)}`, older.length ? { reply_markup: { inline_keyboard: [older] } } : {}, c.id);
  }
  /** @returns {{ notice?: string, list?: boolean, markup?: object }} what to change on the message with the button */
  async function onButton(data, markup, messageId) {
    const [kind, key, arg] = data.split(':');
    if (kind === 'quota') return quota.press(data, messageId);
    if (kind === 'p' || kind === 'q') return { notice: prompts.press(data) };
    if (kind === 'x') {
      const { asked, dropped } = cfg.control ? await stopRun(getChats().find(c => keyOf(c.id) === key)?.id) : {};
      return { notice: [asked ? 'Stopping…' : 'It is not running any more.', dropped].filter(Boolean).join(' ') };
    }
    if (kind === 'r' || kind === 's') {
      if (!cfg.control) return { notice: 'Writing to agents is off. Turn it on in Agent Pool.' };
      const m = held.get(key), c = kind === 'r' ? m?.chat : getChats().find(x => keyOf(x.id) === arg);
      held.delete(key);
      if (!m || !c || Date.now() - m.at > STALE_S * 1000) return { notice: 'That message is no longer waiting. Send it again.' };
      if (kind === 's' && !m.reply) await pick(c.id);
      deliver(c, m.msg, kind === 'r');
      return { markup: { inline_keyboard: [] } };
    }
    if (kind === 'm') {
      const c = getChats().find(x => keyOf(x.id) === key);
      if (!c || !cfg.control) return { notice: 'This chat is no longer in the pool.' };
      await useModel(c, data.split(':').slice(2).join(':'));
      return { markup: { inline_keyboard: [] } };
    }
    if (kind === 'h') {
      const f = offered.get(key);
      if (!f) return { notice: 'This button is too old. Ask the agent for the file again.' };
      sendFile(f).catch(e => push(`${basename(f.file).replace(/[*`]/g, '')} was not sent: ${e.code === 'ENOENT' ? 'it is no longer there.' : e.code?.toFixed ? e.message : 'it could not be read.'}`, {}, f.chat));
      return { notice: 'Sending…' };
    }
    if (kind === 'd' || kind === 'u') {
      const c = getChats().find(x => keyOf(x.id) === key), v = data.split(':')[2];
      if (!c || !cfg.control) return { notice: 'This chat is no longer in the pool.' };
      await (kind === 'd' ? useMode(c, v) : useUltracode(c, v === 'on'));
      return kind === 'd' ? { markup: { inline_keyboard: [] } } : {};
    }
    if (kind === 'g') {
      const c = getChats().find(x => keyOf(x.id) === key);
      if (!c || !cfg.control) return { notice: 'This chat is no longer in the pool.' };
      await useEffort(c, data.split(':')[2] || '');
      return {};                  // the buttons stay: the model may be next
    }
    if (kind === 'w') {
      const c = getChats().find(x => keyOf(x.id) === key);
      if (!c || !canWrite(c)) return { notice: 'This chat cannot be written to.' };
      await pick(c.id);
      push(writingTo(c), {}, c.id);
      return { markup: { inline_keyboard: [] } };
    }
    if (kind === 'send' || kind === 'all' || kind === 'f') return { notice: 'Mute this chat in Telegram instead.' };   // buttons of earlier versions
    const c = getChats().find(x => keyOf(x.id) === key);
    if (!c) return { notice: 'This chat is no longer in the pool.' };
    if (kind === 'o') { await openChat(c); return {}; }
    if (kind === 'e') { await openChat(c, Number(arg) || 0); return {}; }
    return {};
  }
  /** Not waited for: it can take a minute, and buttons go on meanwhile. @param msg { text, images: [{ type, data }] } */
  async function deliver(chat, msg, closed) {
    try { await sendToAgent(chat, msg, closed); } catch (e) { push(`**${plainLabel(chat)}**\nNot sent: ${e.message}`, {}, chat.id); }
  }
  /** The picture of a message: what the agent gets, or why it does not. */
  async function picture(m) {
    const d = m.document;
    if (d && !IMAGE.test(d.mime_type || '')) throw new Error('Only text and pictures (PNG, JPEG, GIF, WebP) can be sent to an agent.');
    const f = d || m.photo.filter(p => !p.file_size || p.file_size <= MAX_IMAGE).at(-1);
    if (!f || f.file_size > MAX_IMAGE) throw new Error('This picture is too large. Send it as a photo, not as a file.');
    const { file_path: path } = await call('getFile', { file_id: f.file_id });
    let data;
    try {
      const r = await fetch(`${API}/file/bot${cfg.token}/${path}`, { signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw 0;
      data = Buffer.from(await r.arrayBuffer());
    } catch { throw new Error('The picture could not be fetched from Telegram. Send it again.'); }   // the cause can hold the token
    if (data.length > MAX_IMAGE) throw new Error('This picture is too large. Send it as a photo, not as a file.');
    return { type: d ? d.mime_type : 'image/jpeg', data: data.toString('base64') };
  }
  const albums = new Map();   // several pictures sent together come as one message each: id -> those so far
  async function onPicture(m) {
    if (!cfg.control) return onText(m);
    const id = m.media_group_id;
    if (!id) return onText(m, [m]);
    if (albums.has(id)) return void albums.get(id).push(m);
    const all = [m]; albums.set(id, all);
    setTimeout(() => { albums.delete(id); updates.inTurn(() => onText({ ...m, caption: all.map(x => x.caption).filter(Boolean).join('\n') }, all)); }, 1000);
  }
  // ── model ──
  const modelName = (list, v) => { const m = list.find(x => x.value === v) || list.find(x => x.id === v && x.value !== 'default') || list.find(x => x.id === v); return m ? m.about?.split(' · ')[0] || m.name : v; };
  /** The chat that is open here; says so when there is none to change. */
  function here() {
    const chat = cfg.current && getChat(cfg.current);
    if (!cfg.control) push('Writing to agents is off. Turn it on in Agent Pool: Settings → Telegram.', menu());
    else if (!chat) push('Open a chat first: tap **Chats**.', menu());
    else return chat;
    return null;
  }
  async function onModel(wanted) {
    const chat = here(); if (!chat) return;
    let have; try { have = models(chat); } catch (e) { return push(e.message, menu()); }
    if (wanted) {
      const m = have.models.find(x => [x.value, x.id, x.name].some(v => v?.toLowerCase() === wanted.toLowerCase()));
      return m ? useModel(chat, m.value) : push(`There is no model called ${wanted.slice(0, 60)}. Tap **Model** to see them.`, menu());
    }
    const now = cfg.models[chat.id] && !have.open ? cfg.models[chat.id] : have.model, st = await stateOf(chat, have), level = st.effort;
    push(`**${plainLabel(chat)}**\n${now ? `The model is ${modelName(have.models, now)}. ` : ''}${level ? `The effort is ${EFFORTS[level] || level}. ` : ''}${st.ultracode ? 'Ultracode is on. ' : ''}Which one should it use?\n\n${have.models.map(m => `• **${m.name}**${m.about ? `: ${m.about}` : ''}`).join('\n')}\n\nMore effort thinks longer and uses more quota.${st.ultracodeOk ? ' Ultracode lets many agents work on one task, which uses far more.' : ''}`,
      { reply_markup: { inline_keyboard: [...have.models.map(m => [{ text: m.name.slice(0, 60), callback_data: `m:${keyOf(chat.id)}:${m.value}`.slice(0, 64) }]), ...effortButtons(chat, have, now), ...(st.ultracodeOk ? [[{ text: `Turn ultracode ${st.ultracode ? 'off' : 'on'}`, callback_data: `u:${keyOf(chat.id)}:${st.ultracode ? 'off' : 'on'}` }]] : [])] } }, chat.id);
  }
  const chosen = (map, id, value) => Object.fromEntries([...Object.entries(map).filter(([x]) => x !== id), [id, value]].slice(-50));
  async function useModel(chat, value) {
    const have = models(chat), { models: list, open } = have;
    try {
      if (open) value = await setModel(chat, value);
      else await save({ models: chosen(cfg.models, chat.id, value) });
      const level = (await stateOf(chat, have)).effort, rows = effortButtons(chat, have, value);
      push(`**${plainLabel(chat)}**\nThe model is now ${modelName(list, value)}${open ? '' : ', from your next message on'}.${level && rows.length ? ` The effort is ${EFFORTS[level] || level}.` : ''}`,
        rows.length ? { reply_markup: { inline_keyboard: rows } } : menu(), chat.id);
    } catch (e) { push(`**${plainLabel(chat)}**\nThe model was not changed: ${e.message}`, {}, chat.id); }
  }
  // How long the model thinks.
  const EFFORTS = { low: 'low', medium: 'medium', high: 'high', xhigh: 'extra high', max: 'max' };
  const stateOf = async (chat, have) => (have.open ? await state(chat).catch(() => null) : { effort: cfg.efforts[chat.id], mode: cfg.modes[chat.id] || 'default' }) || {};
  const levelsOf = (have, model) => (have.models.find(m => m.value === model) || have.models.find(m => m.id === model))?.efforts ?? Object.keys(EFFORTS);
  function effortButtons(chat, have, model) {
    const all = levelsOf(have, model).map(v => { const t = EFFORTS[v] || v; return { text: `${t[0].toUpperCase()}${t.slice(1)} effort`, callback_data: `g:${keyOf(chat.id)}:${v}`.slice(0, 64) }; });
    return all.length ? [all.slice(0, 3), all.slice(3)].filter(r => r.length) : [];
  }
  async function useEffort(chat, wanted) {
    const w = wanted.toLowerCase().trim();
    try {
      const have = models(chat), levels = levelsOf(have, have.open ? have.model : cfg.models[chat.id]);
      const value = levels.find(v => v === w || EFFORTS[v] === w);
      if (!value) return push(levels.length ? `There is no effort called ${wanted.slice(0, 60)}. It can be ${levels.map(v => EFFORTS[v] || v).join(', ')}.` : 'This model has no effort to choose.', menu());
      if (have.open) {
        const got = (await state(chat, { effortLevel: value })).effort;
        if (got !== value) throw new Error(`this model stays at ${EFFORTS[got] || got || 'its own'}.`);
      }
      else await save({ efforts: chosen(cfg.efforts, chat.id, value) });
      push(`**${plainLabel(chat)}**\nThe effort is now ${EFFORTS[value] || value}${have.open ? '' : ', from your next message on'}.`, menu(), chat.id);
    } catch (e) { push(`**${plainLabel(chat)}**\nThe effort was not changed: ${e.message}`, {}, chat.id); }
  }
  async function useUltracode(chat, on) {
    try {
      if (!models(chat).open) throw new Error('it can only be switched in a chat that is open in the editor.');
      const got = await state(chat, { ultracode: on });
      if (got.ultracode !== on) throw new Error('it is not available with this model or account.');
      push(`**${plainLabel(chat)}**\nUltracode is now ${on ? 'on. It uses far more quota' : 'off'}.`, menu(), chat.id);
    } catch (e) { push(`**${plainLabel(chat)}**\nUltracode was not changed: ${e.message}`, {}, chat.id); }
  }
  // ── what it may do without asking ──
  const MODES = {
    default: ['Manual', 'asks before it changes files or runs commands'],
    acceptEdits: ['Accept edits', 'changes files without asking, asks before most commands'],
    plan: ['Plan', 'only reads, and writes a plan for you to accept'],
    auto: ['Auto', 'seldom asks, as a safety check looks at each action instead of you'],
  };
  const modeName = v => MODES[v]?.[0] || v;
  async function onMode(wanted) {
    const chat = here(); if (!chat) return;
    let have; try { have = models(chat); } catch { return push('The mode can only be changed in Claude Code chats on this computer.', menu()); }
    if (wanted) return useMode(chat, wanted);
    const now = (await stateOf(chat, have)).mode;
    push(`**${plainLabel(chat)}**\n${now ? `The mode is ${modeName(now)}. ` : ''}What may it do without asking?\n\n${Object.values(MODES).map(([n, about]) => `• **${n}**: ${about}`).join('\n')}`,
      { reply_markup: { inline_keyboard: [0, 2].map(i => Object.entries(MODES).slice(i, i + 2).map(([v, [n]]) => ({ text: n, callback_data: `d:${keyOf(chat.id)}:${v}` }))) } }, chat.id);
  }
  async function useMode(chat, wanted) {
    const w = wanted.toLowerCase().trim(), v = Object.keys(MODES).find(k => k.toLowerCase() === w || MODES[k][0].toLowerCase() === w);
    if (!v) return push(`There is no mode called ${wanted.slice(0, 60)}. Tap **Mode** to see them.`, menu());
    try {
      const { open } = models(chat);
      if (open) { const got = (await state(chat, { mode: v })).mode; if (got !== v) throw new Error(`it stays at ${modeName(got) || 'what it was'}.`); }
      else await save({ modes: chosen(cfg.modes, chat.id, v) });
      push(`**${plainLabel(chat)}**\nThe mode is now ${modeName(v)}: it ${MODES[v][1]}.${open ? '' : ' That holds from your next message on.'}`, menu(), chat.id);
    } catch (e) { push(`**${plainLabel(chat)}**\nThe mode was not changed: ${e.message}`, {}, chat.id); }
  }
  /** Stops what runs in a chat. What waited for that must not start by itself: it is dropped, and `dropped` says so. */
  async function stopRun(id) {
    const back = id ? dropWaiting(id) : 0, asked = !!id && await cancelRun(id), n = await back;
    return { asked, dropped: n ? `${n} ${n === 1 ? 'message that was' : 'messages that were'} waiting ${n === 1 ? 'was' : 'were'} not sent.` : '' };
  }
  async function onStop() {
    const chat = here(); if (!chat) return;
    if (!canWrite(chat)) return void push('This chat can only be read here, so its agent cannot be stopped from Telegram.', menu());
    // Stopped first, and in any case: an agent can be busy without having said so. The rest is only for the words.
    const seen = seenAtWork(chat.id), { asked, dropped } = await stopRun(chat.id);
    const working = seen || await isAtWork(chat).catch(() => false);
    const idle = asked ? 'Nothing seems to be running in this chat. If something was, it is stopped now.' : 'Nothing is running in this chat.';
    const elsewhere = 'The agent is at work where Telegram cannot reach it, such as in a terminal. Stop it there.';
    push(`**${plainLabel(chat)}**\n${working ? asked ? 'Stopping…' : elsewhere : idle}${dropped && ` ${dropped}`}`, menu(), chat.id);
  }
  const clear = createClear({
    call, wait, link: () => cfg, say: push, askAgain: prompts.askAgain,
    emptied(gone) {
      prompts.deleted(gone);
      for (const [id, l] of live) {
        if (!l.message || !gone(l.message)) continue;
        l.message = null; l.dirty = seenAtWork(id);
      }
      for (const [key, h] of held) if (h.asked?.id && gone(h.asked.id) && Date.now() - h.at < STALE_S * 1000) askHeld(key, ...h.question);
    },
    async hint() {
      const c = cfg.current && getChat(cfg.current);
      return c && canWrite(c) && await isAtWork(c) ? ` The agent of **${plainLabel(c)}** is still at work: /stop stops it.` : '';
    },
  });
  async function onText(m, pictures = []) {
    let text = (m.text || m.caption || '').trim();
    const to = m.reply_to_message?.message_id;
    const word = text.replace(/^[^\p{L}/]+/u, '');       // buttons of earlier versions began with a symbol
    if (word === MENU.chats) text = '/chats';
    else if (word === MENU.exit) text = '/exit';
    else if (word === MENU.model) text = '/model';
    else if (word === MENU.mode) text = '/mode';
    else if (/^Sending: (on|off)$/.test(word)) text = '/off';
    else if (/^Steps: (on|off)$/.test(word)) text = '/steps';
    if (poolPanel.wants(text)) return poolPanel.command(text, m.date);
    if (await quota.command(text)) return;
    // The whole word: /mode-x is a command of the agent's, not ours.
    const [, name, rest = ''] = text.match(/^\/(\w+)(?:@\w+)?(?=\s|$)\s*([\s\S]*)$/) || [], command = name?.toLowerCase();
    const old = m.date && Date.now() / 1000 - m.date > STALE_S;
    if (command === 'exit') {
      const c = cfg.current && getChat(cfg.current), was = cfg.current;
      await pick(null);
      return push(was ? `You left ${c ? `**${plainLabel(c)}**` : 'the chat'}. Tap **Chats** to open one.` : 'No chat is open here. Tap **Chats** to open one.', menu());
    }
    if (command === 'stop') return old ? void push('That /stop was sent a while ago, so nothing was stopped. Send it again if you still want it.', menu()) : onStop();
    if (command === 'clear') {
      if (!old) clear(m.message_id).catch(e => { error = e.message; });   // polling goes on
      return;
    }
    if (command === 'on' || command === 'off') return push('To stop the sounds, mute this chat in Telegram. What is sent here is chosen in Agent Pool: Settings → Telegram.', menu());
    if (command === 'model') return onModel(rest.trim());
    if (command === 'mode') return onMode(rest.trim());
    if (command === 'ultracode') { const c = here(); return c && useUltracode(c, !/off/i.test(rest)); }
    if (command === 'effort') {
      const c = cfg.current && getChat(cfg.current), level = rest.trim();
      return c && cfg.control && level ? useEffort(c, level) : onModel('');
    }
    if (command === 'chats' || command === 'last') return void await call('sendMessage', { chat_id: cfg.chatId, ...chatsMessage() });
    if (command === 'steps') return push('What agents are doing is always shown while they work.', menu());
    if (command === 'start' || command === 'help') return push(`${sendingText()}${howTo()}`, menu());
    if (!text && !pictures.length) return push('Only text and pictures can be sent to an agent.');
    if (old) return push('That message was sent a while ago, when Agent Pool was off, so it was not passed on. Send it again if you still want it.');
    if (to && !pictures.length && prompts.reply(to, text)) return;
    if (!cfg.control) return push('Writing to agents is off. Turn it on in Agent Pool: Settings → Telegram.', menu());
    let images;
    try { images = await Promise.all(pictures.map(picture)); } catch (e) { return push(`Not sent: ${e.message}`); }
    const msg = { text, images };
    // What is typed goes to the chat the user picked, until they pick another. Only a reply goes elsewhere, to the
    // chat of its message, and that does not change the pick.
    const lost = to && !messages.has(to), chat = lost ? null : getChat(to ? messages.get(to) : cfg.current);   // lost: from before a restart
    if (chat && !images.length && prompts.typed(chat.id, text)) return;
    if (chat) { remember(m, chat.id); return void deliver(chat, msg); }
    const choice = getChats().filter(canWrite).slice(0, 30);
    if (!choice.length) return push('No Claude Code chat is running in the pool right now, so there is nothing to write to.', menu());
    const key = hold({ msg, reply: !!to });
    askHeld(key, lost ? 'I no longer know which chat that message is from. Which chat is this for?' : cfg.current ? 'The chat you picked is not in the pool any more. Which chat is this for?' : 'Which chat is this for?', { reply_markup: { inline_keyboard: choice.map(c => [{ text: label(c).slice(0, 120), callback_data: `s:${key}:${keyOf(c.id)}` }]) } });
  }
  const howTo = () => `Use the buttons below. Tap **Chats** to open one${cfg.control ? ', then just type to write to it' : ''}.`;
  async function onUpdate(u) {
    const m = u.message, q = u.callback_query;
    if (!cfg.chatId) {
      if (!code || m?.chat?.type !== 'private' || m.text !== `/start ${code}`) return unlinked.answer(m);
      code = null; activeSince = Date.now();
      await save({ chatId: m.chat.id, chatName: m.from?.username ? '@' + m.from.username : m.from?.first_name || 'Telegram', keys: true });
      call('setMyCommands', { commands: COMMANDS.map(([command, description]) => ({ command, description })) }).catch(() => {});
      return push(`Linked to Agent Pool.\n\n${howTo()}`, menu());
    }
    if (q) {
      if (q.message?.chat?.id !== cfg.chatId) return;
      if (poolPanel.owns(q.data)) return poolPanel.press(q);
      const { notice, list, markup } = await onButton(String(q.data || ''), q.message.reply_markup, q.message.message_id)
        .catch(e => ({ notice: e.message }));
      await call('answerCallbackQuery', { callback_query_id: q.id, ...(notice ? { text: notice.slice(0, 190) } : {}) }).catch(() => {});
      if (markup) await call('editMessageReplyMarkup', { chat_id: cfg.chatId, message_id: q.message.message_id, reply_markup: markup }).catch(() => {});
      if (list) await call('editMessageText', { chat_id: cfg.chatId, message_id: q.message.message_id, ...chatsMessage() }).catch(() => {});
      return;
    }
    if (m?.chat?.id !== cfg.chatId) return;
    await (m.photo || m.document ? onPicture(m) : onText(m));
  }

  const unlinked = createUnlinked({ call });
  const updates = createUpdates({ failed: e => { error = e.message; } });
  async function poll(signal) {
    let offset = cfg.offset ?? undefined;
    while (!signal.aborted) {
      try {
        const list = await call('getUpdates', { timeout: 25, offset, allowed_updates: ['message', 'callback_query'] }, { signal, timeout: 40_000 });
        if (/^(Could not reach|Another program|The bot token)/.test(error || '')) error = null;
        // Noted before acting on them: a command must not run again if the app quits right after.
        if (list.length) await save({ offset: list.at(-1).update_id + 1 });
        for (const u of list) {
          if (signal.aborted) return;
          offset = u.update_id + 1;
          updates.take(u, async () => { if (!signal.aborted) await onUpdate(u); });
        }
      } catch (e) {
        if (signal.aborted) return;
        error = e.code === 409 ? 'Another program is using this bot. Make a separate bot for Agent Pool.'
          : e.code === 401 ? 'The bot token no longer works. Disconnect and paste a new one.' : e.message;
        await wait(e.code === 401 ? 60_000 : 5000, signal);
      }
    }
  }
  function start() {
    abort?.abort();
    abort = new AbortController();
    if (!cfg.chatId) code = randomBytes(12).toString('hex');
    poll(abort.signal);
  }

  /**
   * send: everything on or off. all: every chat, or only chosen ones. id, on: one chat. Turning sending on
   * with nothing chosen means all chats, and unchoosing the last one turns it off, so "on" always sends.
   */
  async function setFollow({ id, on, all, send }) {
    const wasOn = cfg.send;
    if (typeof send === 'boolean') {
      if (send && !wasOn) activeSince = Date.now();
      return save({ send, ...(send && !cfg.all && !Object.keys(cfg.follow).length ? { all: true, mute: [] } : {}) });
    }
    if (typeof all === 'boolean') {
      if (all) { if (!wasOn || !cfg.all) activeSince = Date.now(); return save({ send: true, all: true, mute: [] }); }
      return save({ all: false, send: wasOn && !!Object.keys(cfg.follow).length });
    }
    if (typeof id !== 'string' || !id) throw new Error('No chat given.');
    if (wasOn && cfg.all) return save({ mute: on ? cfg.mute.filter(x => x !== id) : [...cfg.mute.filter(x => x !== id), id].slice(-MAX_FOLLOWED) });
    // Sending was off: this chat alone, not whatever was chosen before.
    const follow = wasOn ? { ...cfg.follow } : {};
    if (on) follow[id] = Date.now(); else delete follow[id];
    const kept = Object.entries(follow).sort((a, b) => b[1] - a[1]).slice(0, MAX_FOLLOWED);
    await save({ send: kept.length > 0, all: false, follow: Object.fromEntries(kept) });
  }

  /** From the app: any of them. */
  async function setOptions(o) {
    const patch = {};
    for (const k of ['alerts', 'prompts', 'control']) if (typeof o[k] === 'boolean') patch[k] = o[k];
    if (patch.control === false) held.clear();
    await save(patch);
  }

  return {
    setOptions, step, prompts,
    get options() { return { prompts: !!cfg.chatId && cfg.prompts, control: !!cfg.chatId && cfg.control, alerts: !!cfg.chatId && cfg.alerts }; },
    follows: id => !!cfg.chatId && followedSince(id) != null,
    /** Asks about one of an agent's prompts; resolves with the hook's answer or null. */
    ask: (chat, { tool, input, signal }) => prompts.ask({ session: chat.id, tool, input, signal, chat: chat.id, label: `${plainLabel(chat)} (${chat.agent})` }),
    alert(line) { if (cfg.chatId && cfg.alerts) push(line); },
    notice(chat, text, cancelId) {
      return push(`**${plainLabel(chat)}**\n${text}`, cancelId ? { reply_markup: { inline_keyboard: [[{ text: 'Stop', callback_data: `x:${keyOf(cancelId)}` }]] } } : {}, cancelId || chat.id);
    },
    sending: sent.sending, queued: sent.queued, turnOver: sent.turnOver, turnEnded,
    runOver: sent.runOver, runEnded: sent.runEnded, editorClosed: sent.editorClosed,
    /** Whether the user waits for an answer to something sent from here. */
    awaits: id => sent.since(id) != null,
    /** Only one place can write to a chat at a time: the user decides. */
    offer(chat, msg, { open }) {
      // Written while the last question is still open: one question for all of it.
      for (const [k, h] of held) if (h.chat?.id === chat.id && Date.now() - h.at < STALE_S * 1000) { msg = joined([h.msg, msg]); held.delete(k); }
      const key = hold({ chat, msg });
      askHeld(key, `**${plainLabel(chat)}**\n${open ? `This chat is open on the computer. A chat can only go on in one place at a time.\n\nClose it there and send your message now? You can open it again on the computer later, with everything said here.`
        : 'I cannot tell whether this chat is open on the computer. If it is, close it there first: written to from two places, a chat loses messages.'}`,
        { reply_markup: { inline_keyboard: [[{ text: open ? 'Close it there and send' : 'It is closed, send now', callback_data: `r:${key}` }]] } }, chat.id);
    },
    get linked() { return !!cfg.chatId; },
    answer, said, setFollow,
    modelOf: id => cfg.models[id] || null, effortOf: id => cfg.efforts[id] || null, modeOf: id => cfg.modes[id] || null,
    async init() {
      if (demo) return;
      try {
        const saved = JSON.parse(await readFile(FILE, 'utf8'));
        // Before 0.2.4 there was no `send`, and nothing was followed until chosen: leave it so.
        cfg = { ...EMPTY, ...saved, send: saved.send ?? !!(saved.all || Object.keys(saved.follow || {}).length) };
      } catch { return; }
      if (cfg.token) start();
      setTimeout(takeName, 8000).unref();      // when the chats are known
      if (cfg.chatId && !cfg.keys) { await save({ keys: true }).catch(() => {}); push(`Agent Pool was updated. ${howTo()}`, { ...menu(), disable_notification: true }); }
      if (cfg.chatId) call('setMyCommands', { commands: COMMANDS.map(([command, description]) => ({ command, description })) }).catch(() => {});
    },
    async connect(token) {
      if (demo) throw new Error('Demo mode: Telegram is disabled.');
      token = String(token || '').trim();
      if (!/^\d{5,}:[\w-]{30,}$/.test(token)) throw new Error('That is not a bot token. It looks like 123456789:AAE… and comes from @BotFather.');
      let me;
      try { me = await call('getMe', {}, { token }); }
      catch (e) { throw new Error(e.code === 401 || e.code === 404 ? 'Telegram does not know this token. Copy it again from @BotFather.' : e.message); }
      const hook = await call('getWebhookInfo', {}, { token });
      if (hook.url) throw new Error('This bot is used by another service (it has a webhook). Make a separate bot for Agent Pool.');
      queue.length = 0; error = null; messages.clear(); live.clear();
      await save({ ...EMPTY, token, bot: me.username });
      start();
    },
    async disconnect() {
      clearTimeout(nameTimer); await naming;
      if (cfg.ownName && cfg.name && cfg.name !== cfg.ownName) await call('setMyName', { name: cfg.ownName }).catch(() => {});
      abort?.abort(); abort = null; code = null; error = null; queue.length = 0; messages.clear(); live.clear(); prompts.closeAll();
      cfg = { ...EMPTY }; held.clear(); sent.clear();
      await saving;
      await rm(FILE, { force: true });
    },
    test() {
      if (!cfg.chatId) throw new Error('Link Telegram first.');
      push('Test message from Agent Pool.');
    },
    view() {
      return {
        demo, bot: cfg.bot, linked: !!cfg.chatId, chatName: cfg.chatName, error, send: cfg.send, all: cfg.all, alerts: cfg.alerts, prompts: cfg.prompts, control: cfg.control,
        link: cfg.token && !cfg.chatId && code ? `https://t.me/${cfg.bot}?start=${code}` : null,
        chats: getChats().map(c => ({ ...c, where: where(c), label: label(c), followed: followed(c.id) })),
      };
    },
    close() { abort?.abort(); },
  };
}
