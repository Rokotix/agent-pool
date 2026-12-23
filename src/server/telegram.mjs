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
import { join } from 'node:path';
import { createPrompts } from './approvals.mjs';

const API = process.env.AP_TELEGRAM_API || 'https://api.telegram.org';
const PART = 3500, MAX_PARTS = 6, MAX_QUEUE = 100, MAX_FOLLOWED = 200, MAX_COPIES = 200, MAX_MESSAGES = 1000;
const STALE_S = 300;                      // a command older than this was sent while the app was off
const STEP_LINES = 12, STEP_EVERY = 5000;
const HELP = '/chats: choose chats\n/last: read earlier answers\n/steps: show or hide what agents are doing\n/stop: follow none';
const keyOf = id => createHash('sha256').update(id).digest('hex').slice(0, 12);   // buttons carry 64 bytes at most
const wait = (ms, signal) => new Promise(r => {
  const t = setTimeout(r, ms); signal?.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true });
});

// ── text ──
const escHtml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function inline(s) {
  return s.split(/(`[^`\n]+`)/).map((p, i) => i % 2 ? `<code>${escHtml(p.slice(1, -1))}</code>`
    : escHtml(p).replace(/^#{1,6}\s+(.+)$/gm, (_, t) => `<b>${t.replace(/\*\*/g, '')}</b>`)
      .replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)"]+)\)/g, '<a href="$2">$1</a>')).join('');
}
/** The Markdown agents write, as Telegram's HTML. */
export function toHtml(md) {
  return md.split(/^(```[^\n]*\n[\s\S]*?\n?```[ \t]*)$/m).map((p, i) => i % 2
    ? `<pre>${escHtml(p.replace(/^```[^\n]*\n/, '').replace(/\n?```[ \t]*$/, ''))}</pre>` : inline(p)).join('');
}
/** Splits at line ends, closing and reopening a code block that a cut goes through. */
export function split(text, max = PART) {
  const parts = []; let cur = '', fence = false;
  const flush = () => { if (cur.trim()) parts.push(fence ? cur + '```' : cur.trimEnd()); cur = fence ? '```\n' : ''; };
  for (let line of text.split('\n')) {
    for (; line.length > max; line = line.slice(max)) { flush(); cur += line.slice(0, max) + '\n'; }
    if (cur.length + line.length > max) flush();
    cur += line + '\n';
    if (/^```/.test(line)) fence = !fence;
  }
  fence = false; flush();
  return parts;
}

export function createTelegram({ dataDir, demo = false, getChats, history, sendToAgent, cancelRun }) {
  const FILE = join(dataDir, 'telegram.json');
  // follow: session id -> when it was turned on. all: follow every chat.
  // copies: chats started from Telegram. offset: the next update to take from Telegram.
  const EMPTY = { token: null, bot: null, chatId: null, chatName: null, all: false, follow: {}, steps: false, alerts: true, prompts: false, control: false, copies: [], offset: null };
  let cfg = { ...EMPTY }, code = null, error = null, abort = null, sending = false;
  let activeSince = Date.now();         // answers from before the app started or the bot was linked are not sent
  const queue = [];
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
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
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
  const prompts = createPrompts({
    say: (text, chat) => split(text).forEach(p => push(p, {}, chat)),
    async ask(text, buttons, chat) {
      const m = await now('sendMessage', text, { reply_markup: { inline_keyboard: buttons } });
      remember(m, chat);
      return m.message_id;
    },
    edit: (id, text, buttons) => now('editMessageText', text, { message_id: id, reply_markup: { inline_keyboard: buttons } }),
  });

  // ── sending: in order, retried while Telegram cannot be reached ──
  function push(text, extra = {}, chat = null) {
    if (!cfg.chatId) return;
    queue.push({ text, extra, chat, chatId: cfg.chatId });
    if (queue.length > MAX_QUEUE) queue.shift();
    pump();
  }
  async function pump() {
    if (sending) return;
    sending = true;
    try {
      while (queue.length && cfg.chatId) {
        const m = queue[0], drop = () => { if (queue[0] === m) queue.shift(); };
        if (m.chatId !== cfg.chatId) { drop(); continue; }
        const base = { chat_id: m.chatId, link_preview_options: { is_disabled: true }, ...m.extra };
        try {
          const sent = await call('sendMessage', m.plain ? { ...base, text: m.text } : { ...base, text: toHtml(m.text), parse_mode: 'HTML' });
          remember(sent, m.chat); drop(); error = null;
        } catch (e) {
          if (e.code === 400 && !m.plain) { m.plain = true; continue; }      // formatting it did not take
          error = e.code === 403 ? 'The bot is blocked in Telegram. Unblock it to get messages.' : e.message;
          if (e.code >= 400 && e.code < 500 && e.code !== 429) { drop(); continue; }
          await wait((e.retryAfter || 5) * 1000);
        }
      }
    } finally { sending = false; }
  }

  const label = c => [c.project, c.title].filter(Boolean).join(' · ') || c.id.split('/').pop().slice(0, 8);
  const plainLabel = c => label(c).replace(/[*`\n]/g, '');
  const where = c => c.where === 'App' && cfg.copies.includes(c.id) ? 'from Telegram' : c.where;
  const heading = c => `**${plainLabel(c)}**\n${[c.agent, where(c)].filter(Boolean).join(' · ')}`;
  const followedSince = id => cfg.all ? activeSince : Object.hasOwn(cfg.follow, id) ? Math.max(cfg.follow[id], activeSince) : null;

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
    const since = followedSince(chat.id);
    if (!cfg.chatId || since == null || a.at < since || repeated(a.at, a.text)) return;
    prompts.settleAll(chat.id, a.at);
    live.delete(chat.id);
    show(chat, a.text);
  }
  function show(chat, text) {
    const parts = split(text);
    const shown = parts.slice(0, MAX_PARTS);
    if (parts.length > MAX_PARTS) shown[MAX_PARTS - 1] += '\n\n… Too long for Telegram. The rest is in the chat itself.';
    shown.forEach((p, i) => push(i ? p : `${heading(chat)}\n\n${p}`, {}, chat.id));
  }

  // One message per turn, edited as the agent goes on, so that many agents do not flood the chat.
  function step(chat, s) {
    const since = followedSince(chat.id);
    if (!cfg.chatId || !cfg.steps || since == null || s.at < since || repeated(s.at, s.text)) return;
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
    const text = `⏳ ${heading(l.chat)}\n\n${more > 0 ? `… ${more} earlier\n` : ''}${l.lines.map(x => '• ' + x).join('\n')}`;
    try {
      if (l.message) await now('editMessageText', text, { message_id: l.message });
      else { const m = await now('sendMessage', text, { disable_notification: true }); l.message = m.message_id; remember(m, l.chat.id); }
    } catch (e) { if (e.retryAfter) stepsAt = Date.now() + e.retryAfter * 1000; }
    l.busy = false;
  }
  setInterval(flushSteps, 1500).unref();

  // ── the bot's side ──
  function chatsMessage() {
    const chats = getChats().slice(0, 30);
    return {
      text: chats.length ? 'Chats running in the pool. Tap one to get its answers here.' : 'No chats are running in the pool right now.',
      reply_markup: { inline_keyboard: [
        [{ text: `${cfg.all ? '✅' : '▫️'} All chats`, callback_data: 'all' }],
        ...(cfg.all ? [] : chats.map(c => [{ text: `${Object.hasOwn(cfg.follow, c.id) ? '✅' : '▫️'} ${label(c)} (${[c.agent, where(c)].filter(Boolean).join(', ')})`.slice(0, 120), callback_data: `f:${keyOf(c.id)}` }])),
      ] },
    };
  }
  function lastMessage() {
    const chats = getChats().slice(0, 30);
    return {
      text: chats.length ? 'Tap a chat to read its last answers.' : 'No chats are running in the pool right now.',
      reply_markup: { inline_keyboard: chats.map(c => [{ text: `${label(c)} (${[c.agent, where(c)].filter(Boolean).join(', ')})`.slice(0, 120), callback_data: `h:${keyOf(c.id)}` }]) },
    };
  }
  async function onButton(data) {
    const [kind, key] = data.split(':');
    if (kind === 'p' || kind === 'q') return prompts.press(data);
    if (kind === 'x') return cfg.control && await cancelRun(cfg.copies.find(id => keyOf(id) === key)) ? 'Stopping…' : 'It is not running any more.';
    if (data === 'all') { await setFollow({ all: !cfg.all }); return ''; }
    const c = getChats().find(x => keyOf(x.id) === key);
    if (!c) return 'This chat is no longer in the pool.';
    if (kind === 'f') { await setFollow({ id: c.id, on: !Object.hasOwn(cfg.follow, c.id) }); return ''; }
    if (kind === 'h') {
      const list = await history(c.id, 3) || [];
      for (const a of list) show(c, `${new Date(a.at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}\n\n${a.text}`);
      return list.length ? '' : 'No answers yet.';
    }
    return '';
  }
  async function onText(m) {
    const text = (m.text || '').trim(), to = m.reply_to_message?.message_id;
    if (/^\/chats\b/.test(text)) return void await call('sendMessage', { chat_id: cfg.chatId, ...chatsMessage() });
    if (/^\/last\b/.test(text)) return void await call('sendMessage', { chat_id: cfg.chatId, ...lastMessage() });
    if (/^\/steps\b/.test(text)) { await setOptions({ steps: !cfg.steps }); return push(cfg.steps ? 'Steps are shown while agents work. /steps to hide them.' : 'Steps are hidden.'); }
    if (/^\/stop\b/.test(text)) { await setFollow({ none: true }); return push('No chat is followed now. /chats to choose again.'); }
    if (/^\/(start|help)\b/.test(text)) return push(HELP);
    if (!to) return push(`${cfg.control ? 'To write to an agent, reply to one of its messages.' : 'Sending messages to agents is off. Turn it on in Agent Pool: Settings → Telegram.'}\n\n${HELP}`);
    if (!text) return push('Only text can be sent to an agent.');
    if (m.date && Date.now() / 1000 - m.date > STALE_S) return push('That message was sent a while ago, when Agent Pool was off, so it was not passed on. Send it again if you still want it.');
    if (prompts.reply(to, text)) return;
    if (!cfg.control) return push('Sending messages to agents is off. Turn it on in Agent Pool: Settings → Telegram.');
    const id = messages.get(to), chat = getChats().find(c => c.id === id);
    if (!chat) return push('I no longer know which chat that message belongs to. Use /last and reply to an answer from there.');
    try { await sendToAgent(chat, text); } catch (e) { push(`⚠️ **${plainLabel(chat)}**\nNot sent: ${e.message}`, {}, chat.id); }
  }
  async function onUpdate(u) {
    const m = u.message, q = u.callback_query;
    if (!cfg.chatId) {
      if (!code || m?.chat?.type !== 'private' || m.text !== `/start ${code}`) return;
      code = null; activeSince = Date.now();
      await save({ chatId: m.chat.id, chatName: m.from?.username ? '@' + m.from.username : m.from?.first_name || 'Telegram' });
      push('Linked to Agent Pool. Answers from the chats you follow arrive here.\n\n' + HELP);
      return;
    }
    if (q) {
      if (q.message?.chat?.id !== cfg.chatId) return;
      const notice = await onButton(String(q.data || '')).catch(e => e.message);
      await call('answerCallbackQuery', { callback_query_id: q.id, ...(notice ? { text: notice.slice(0, 190) } : {}) }).catch(() => {});
      if (q.data === 'all' || q.data?.startsWith('f:')) await call('editMessageText', { chat_id: cfg.chatId, message_id: q.message.message_id, ...chatsMessage() }).catch(() => {});
      return;
    }
    if (m?.chat?.id !== cfg.chatId) return;
    await onText(m);
  }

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
          await onUpdate(u).catch(e => { error = e.message; });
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

  async function setFollow({ id, on, all, none }) {
    if (none) return save({ all: false, follow: {} });
    if (all != null) { if (all) activeSince = Date.now(); return save({ all: !!all }); }
    if (typeof id !== 'string' || !id) throw new Error('No chat given.');
    const follow = { ...cfg.follow };
    if (on) follow[id] = Date.now(); else delete follow[id];
    await save({ follow: Object.fromEntries(Object.entries(follow).sort((a, b) => b[1] - a[1]).slice(0, MAX_FOLLOWED)) });
  }

  /** From the app: any of them. From Telegram only `steps`. */
  async function setOptions(o) {
    const patch = {};
    for (const k of ['steps', 'alerts', 'prompts', 'control']) if (typeof o[k] === 'boolean') patch[k] = o[k];
    if (patch.steps === false) live.clear();
    await save(patch);
  }

  return {
    setOptions, step, prompts,
    get options() { return { prompts: !!cfg.chatId && cfg.prompts, control: !!cfg.chatId && cfg.control, alerts: !!cfg.chatId && cfg.alerts }; },
    follows: id => !!cfg.chatId && followedSince(id) != null,
    isCopy: id => cfg.copies.includes(id),
    /** Asks about one of an agent's prompts; resolves with the hook's answer or null. */
    ask: (chat, { tool, input, signal }) => prompts.ask({ session: chat.id, tool, input, signal, chat: chat.id, label: `${plainLabel(chat)} (${chat.agent})` }),
    alert(line) { if (cfg.chatId && cfg.alerts) push(line); },
    notice(chat, text, cancelId) {
      push(`**${plainLabel(chat)}**\n${text}`, cancelId ? { reply_markup: { inline_keyboard: [[{ text: '⏹ Stop', callback_data: `x:${keyOf(cancelId)}` }]] } } : {}, cancelId || chat.id);
    },
    /** A chat started or continued from here: it is followed, and later messages go on in it. */
    async addCopy(id) {
      await save({ copies: [...cfg.copies.filter(x => x !== id), id].slice(-MAX_COPIES) });
      if (followedSince(id) == null) await setFollow({ id, on: true });
    },
    get linked() { return !!cfg.chatId; },
    answer, setFollow,
    async init() {
      if (demo) return;
      try { cfg = { ...EMPTY, ...JSON.parse(await readFile(FILE, 'utf8')) }; } catch { return; }
      if (cfg.token) start();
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
      abort?.abort(); abort = null; code = null; error = null; queue.length = 0; messages.clear(); live.clear(); prompts.closeAll();
      cfg = { ...EMPTY };
      await saving;
      await rm(FILE, { force: true });
    },
    test() {
      if (!cfg.chatId) throw new Error('Link Telegram first.');
      push('Test message from Agent Pool.');
    },
    view() {
      return {
        demo, bot: cfg.bot, linked: !!cfg.chatId, chatName: cfg.chatName, error, all: cfg.all, steps: cfg.steps, alerts: cfg.alerts, prompts: cfg.prompts, control: cfg.control,
        link: cfg.token && !cfg.chatId && code ? `https://t.me/${cfg.bot}?start=${code}` : null,
        chats: getChats().map(c => ({ ...c, where: where(c), label: label(c), followed: cfg.all || Object.hasOwn(cfg.follow, c.id) })),
      };
    },
    close() { abort?.abort(); },
  };
}
