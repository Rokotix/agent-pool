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
const PART = 3500, MAX_PARTS = 6, MAX_QUEUE = 100, MAX_FOLLOWED = 200, MAX_MESSAGES = 1000;
const STALE_S = 300;                      // a command older than this was sent while the app was off
const PAGE = 3;                           // turns shown of a chat at a time
const STEP_LINES = 12, STEP_EVERY = 5000;
const COMMANDS = [['on', 'Send answers here'], ['off', 'Stop sending answers'], ['chats', 'Open a chat, choose which to follow'], ['steps', 'Show or hide what agents are doing']];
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

export function createTelegram({ dataDir, demo = false, getChats, getChat, conversation, sendToAgent, cancelRun }) {
  const FILE = join(dataDir, 'telegram.json');
  // send: whether answers are sent at all. all: from every chat but the muted; otherwise from those in
  // follow, session id -> when it was turned on.
  // current: the chat that what is typed goes to. offset: the next update to take from Telegram.
  const EMPTY = { token: null, bot: null, chatId: null, chatName: null, send: true, all: true, follow: {}, mute: [], steps: false, alerts: true, prompts: false, control: false, current: null, offset: null, keys: false };
  let cfg = { ...EMPTY }, code = null, error = null, abort = null, sending = false;
  let activeSince = Date.now();         // answers from before the app started or the bot was linked are not sent
  const queue = [];
  const held = new Map();               // key -> { chat?, text, at }: messages waiting for the user to say where or how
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
  const where = c => c.where;
  const heading = c => `**${plainLabel(c)}**\n${[c.agent, where(c)].filter(Boolean).join(' · ')}`;
  const followedSince = id => !cfg.send ? null
    : cfg.all ? (cfg.mute.includes(id) ? null : activeSince) : Object.hasOwn(cfg.follow, id) ? Math.max(cfg.follow[id], activeSince) : null;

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
    // With several agents answering, one tap says which of them the next message is for.
    const write = canWrite(chat) && chat.id !== cfg.current ? { reply_markup: { inline_keyboard: [[{ text: '✍️ Write to this chat', callback_data: `w:${keyOf(chat.id)}` }]] } } : {};
    shown.forEach((p, i) => push(i ? p : `${heading(chat)}\n\n${p}`, i === shown.length - 1 ? write : {}, chat.id));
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
  const followed = id => followedSince(id) != null;
  const sendingText = () => !cfg.send ? '🔕 Answers are not sent here. /on to send them.'
    : cfg.all ? `🔔 Answers of all chats are sent here${cfg.mute.length ? ', but not of the muted' : ''}.` : '🔔 Answers of the chosen chats are sent here.';
  function chatsMessage() {
    const chats = getChats().slice(0, 30);
    return {
      text: `${sendingText()}\n\n${chats.length ? 'Tap a chat to open it.' : 'No chats are running in the pool right now.'}`,
      reply_markup: { inline_keyboard: [
        [{ text: cfg.send ? '🔔 Sending: on' : '🔕 Sending: off', callback_data: 'send' }, { text: `${cfg.send && cfg.all ? '✅' : '▫️'} All chats`, callback_data: 'all' }],
        ...chats.map(c => [{ text: `${c.id === cfg.current && canWrite(c) ? '✍️' : followed(c.id) ? '🔔' : '🔕'} ${label(c)} (${[c.agent, where(c)].filter(Boolean).join(', ')})`.slice(0, 120), callback_data: `o:${keyOf(c.id)}` }]),
      ] },
    };
  }
  const followButton = c => ({ text: followed(c.id) ? '🔔 Answers are sent (tap to mute)' : '🔕 Send new answers of this chat', callback_data: `f:${keyOf(c.id)}` });
  const olderButton = (c, skip, turns) => turns > skip + PAGE ? [{ text: '⬆️ Earlier', callback_data: `e:${keyOf(c.id)}:${skip + PAGE}` }] : [];
  const cut = (t, n) => t.length > n ? t.slice(0, n).trimEnd() + ' …' : t;
  const clock = at => new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  const canWrite = c => cfg.control && !c.remote && c.agent === 'Claude';
  const hold = m => {
    const key = randomBytes(5).toString('hex');
    held.set(key, { ...m, at: Date.now() });
    if (held.size > 50) held.delete(held.keys().next().value);
    return key;
  };
  const MENU = { chats: '💬 Chats', send: () => cfg.send ? '🔔 Sending: on' : '🔕 Sending: off', steps: () => `👣 Steps: ${cfg.steps ? 'on' : 'off'}` };
  /** The buttons under the text field; sent again when what they say changes. */
  const menu = () => ({ reply_markup: { keyboard: [[{ text: MENU.chats }, { text: MENU.send() }, { text: MENU.steps() }]], resize_keyboard: true, is_persistent: true } });
  /** Where the user is writing to, as a line. */
  const writingTo = c => canWrite(c) ? `✍️ You are writing to **${plainLabel(c)}**. Just type.`
    : c.remote ? 'This chat runs on another device, so it can only be read here.' : c.agent !== 'Claude' ? 'Codex chats can only be read here.'
      : 'Writing to agents is off. Turn it on in Agent Pool: Settings → Telegram.';
  /** Shows a chat as it stands: its last turns, the newest answer in full, and what the agent is doing. */
  async function openChat(c, skip = 0) {
    if (canWrite(c)) await save({ current: c.id });
    const talk = await conversation(c.id) || { turns: [], steps: [] };
    const end = talk.turns.length - skip, page = talk.turns.slice(Math.max(0, end - PAGE), Math.max(0, end));
    push(`${heading(c)}${skip ? ' · earlier' : ''}`, {}, c.id);
    page.forEach((t, i) => {
      const newest = !skip && i === page.length - 1;
      if (t.user) push(`👤 **You** · ${clock(t.at)}\n${cut(t.user, 1000)}`, {}, c.id);
      if (!t.answer) return;
      const parts = split(newest ? t.answer : cut(t.answer, 1500)), shown = parts.slice(0, MAX_PARTS);
      if (parts.length > MAX_PARTS) shown[MAX_PARTS - 1] += '\n\n… Too long for Telegram. The rest is in the chat itself.';
      shown.forEach((p, k) => push(k ? p : `🤖 **${c.agent}**\n${p}`, {}, c.id));
    });
    // Without an answer to the last message the agent is still at it.
    const working = !skip && c.active && page.length && !page.at(-1).answer && !page.at(-1).stopped;
    const status = !page.length ? 'Nothing has been said here yet.' : skip ? 'Earlier messages of this chat.'
      : working ? `⏳ Working…${talk.steps.length ? '\n' + talk.steps.map(x => '• ' + x.replace(/[*`]/g, '').slice(0, 160)).join('\n') : ''}` : page.at(-1).stopped ? '⏹ The last turn was stopped.' : 'This is the latest.';
    const older = olderButton(c, skip, talk.turns.length);
    push(skip ? status : `${status}\n\n${writingTo(c)}`, { reply_markup: { inline_keyboard: [[followButton(c)], ...(older.length ? [older] : [])] } }, c.id);
  }
  /** @returns {{ notice?: string, list?: boolean, markup?: object }} what to change on the message with the button */
  async function onButton(data, markup) {
    const [kind, key, arg] = data.split(':');
    if (kind === 'p' || kind === 'q') return { notice: prompts.press(data) };
    if (kind === 'x') return { notice: cfg.control && await cancelRun(getChats().find(c => keyOf(c.id) === key)?.id) ? 'Stopping…' : 'It is not running any more.' };
    if (kind === 'r' || kind === 's') {
      const m = held.get(key), c = kind === 'r' ? m?.chat : getChats().find(x => keyOf(x.id) === arg);
      held.delete(key);
      if (!m || !c || Date.now() - m.at > STALE_S * 1000) return { notice: 'That message is no longer waiting. Send it again.' };
      await save({ current: c.id });
      await deliver(c, m.text, kind === 'r');
      return { markup: { inline_keyboard: [] } };
    }
    if (kind === 'w') {
      const c = getChats().find(x => keyOf(x.id) === key);
      if (!c || !canWrite(c)) return { notice: 'This chat cannot be written to.' };
      await save({ current: c.id });
      push(writingTo(c), {}, c.id);
      return { markup: { inline_keyboard: [] } };
    }
    if (kind === 'send') { await setFollow({ send: !cfg.send }); return { list: true }; }
    if (kind === 'all') { await setFollow({ all: !(cfg.send && cfg.all) }); return { list: true }; }
    const c = getChats().find(x => keyOf(x.id) === key);
    if (!c) return { notice: 'This chat is no longer in the pool.' };
    if (kind === 'o') { await openChat(c); return {}; }
    if (kind === 'e') { await openChat(c, Number(arg) || 0); return {}; }
    if (kind === 'f') {
      const on = !followed(c.id);
      await setFollow({ id: c.id, on });
      const rows = (markup?.inline_keyboard || []).map(r => r.map(b => b.callback_data === data ? followButton(c) : b));
      return { notice: on ? 'New answers of this chat are sent here.' : 'Muted.', markup: { inline_keyboard: rows } };
    }
    return {};
  }
  async function deliver(chat, text, closed) {
    try { await sendToAgent(chat, text, closed); } catch (e) { push(`⚠️ **${plainLabel(chat)}**\nNot sent: ${e.message}`, {}, chat.id); }
  }
  async function onText(m) {
    let text = (m.text || '').trim();
    const to = m.reply_to_message?.message_id;
    if (text === MENU.chats) text = '/chats';
    else if (/^(🔔|🔕) Sending: (on|off)$/u.test(text)) text = /on$/.test(text) ? '/off' : '/on';
    else if (/^👣 Steps: (on|off)$/u.test(text)) text = '/steps';
    if (/^\/on\b/.test(text)) { await setFollow({ send: true }); return push(sendingText(), menu()); }
    if (/^\/(off|stop)\b/.test(text)) { await setFollow({ send: false }); return push(sendingText(), menu()); }
    if (/^\/(chats|last)\b/.test(text)) return void await call('sendMessage', { chat_id: cfg.chatId, ...chatsMessage() });
    if (/^\/steps\b/.test(text)) { await setOptions({ steps: !cfg.steps }); return push(cfg.steps ? '👣 Steps are shown while agents work.' : 'Steps are hidden.', menu()); }
    if (/^\/(start|help)\b/.test(text)) return push(`${sendingText()}\n\n${howTo()}`, menu());
    if (!text) return push('Only text can be sent to an agent.');
    if (m.date && Date.now() / 1000 - m.date > STALE_S) return push('That message was sent a while ago, when Agent Pool was off, so it was not passed on. Send it again if you still want it.');
    if (to && prompts.reply(to, text)) return;
    if (!cfg.control) return push('Writing to agents is off. Turn it on in Agent Pool: Settings → Telegram.', menu());
    // A reply goes to the chat of that message; anything else to the chat being written to.
    const chat = getChat((to && messages.get(to)) || cfg.current);
    if (chat) { if (canWrite(chat) && chat.id !== cfg.current) await save({ current: chat.id }); return deliver(chat, text); }
    const choice = getChats().filter(canWrite).slice(0, 30);
    if (!choice.length) return push('No Claude Code chat is running in the pool right now, so there is nothing to write to.', menu());
    if (choice.length === 1) { await save({ current: choice[0].id }); return deliver(choice[0], text); }
    const key = hold({ text });
    push('Which chat is this for?', { reply_markup: { inline_keyboard: choice.map(c => [{ text: label(c).slice(0, 120), callback_data: `s:${key}:${keyOf(c.id)}` }]) } });
  }
  const howTo = () => `Use the buttons below. Tap **Chats** to open one${cfg.control ? ', then just type to write to it' : ''}.`;
  async function onUpdate(u) {
    const m = u.message, q = u.callback_query;
    if (!cfg.chatId) {
      if (!code || m?.chat?.type !== 'private' || m.text !== `/start ${code}`) return;
      code = null; activeSince = Date.now();
      await save({ chatId: m.chat.id, chatName: m.from?.username ? '@' + m.from.username : m.from?.first_name || 'Telegram' });
      call('setMyCommands', { commands: COMMANDS.map(([command, description]) => ({ command, description })) }).catch(() => {});
      await save({ keys: true });
      push(`Linked to Agent Pool.\n\n${sendingText()}\n\n${howTo()}`, menu());
      return;
    }
    if (q) {
      if (q.message?.chat?.id !== cfg.chatId) return;
      const { notice, list, markup } = await onButton(String(q.data || ''), q.message.reply_markup).catch(e => ({ notice: e.message }));
      await call('answerCallbackQuery', { callback_query_id: q.id, ...(notice ? { text: notice.slice(0, 190) } : {}) }).catch(() => {});
      if (markup) await call('editMessageReplyMarkup', { chat_id: cfg.chatId, message_id: q.message.message_id, reply_markup: markup }).catch(() => {});
      if (list) await call('editMessageText', { chat_id: cfg.chatId, message_id: q.message.message_id, ...chatsMessage() }).catch(() => {});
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
    /** Asks about one of an agent's prompts; resolves with the hook's answer or null. */
    ask: (chat, { tool, input, signal }) => prompts.ask({ session: chat.id, tool, input, signal, chat: chat.id, label: `${plainLabel(chat)} (${chat.agent})` }),
    alert(line) { if (cfg.chatId && cfg.alerts) push(line); },
    notice(chat, text, cancelId) {
      push(`**${plainLabel(chat)}**\n${text}`, cancelId ? { reply_markup: { inline_keyboard: [[{ text: '⏹ Stop', callback_data: `x:${keyOf(cancelId)}` }]] } } : {}, cancelId || chat.id);
    },
    /** The user wrote to this chat, so its answer is sent even if it was muted. */
    async expectAnswer(id) { if (followedSince(id) == null) await setFollow({ id, on: true }); },
    /** Only one place can write to a chat at a time: the user decides. */
    offer(chat, text, { open, working }) {
      const key = hold({ chat, text });
      push(`**${plainLabel(chat)}**\n${open ? `This chat is open on the computer${working ? ', and the agent is still working there' : ''}. A chat can only go on in one place at a time.\n\nClose it there and send your message now? ${working ? '**What the agent is doing now is stopped.** ' : ''}You can open it again on the computer later, with everything said here.`
        : 'I cannot tell whether this chat is open on the computer. If it is, close it there first: written to from two places, a chat loses messages.'}`,
        { reply_markup: { inline_keyboard: [[{ text: open ? (working ? '⏹ Stop it there and send' : '▶️ Close it there and send') : '▶️ It is closed, send now', callback_data: `r:${key}` }]] } }, chat.id);
    },
    get linked() { return !!cfg.chatId; },
    answer, setFollow,
    async init() {
      if (demo) return;
      try {
        const saved = JSON.parse(await readFile(FILE, 'utf8'));
        // Before 0.2.4 there was no `send`, and nothing was followed until chosen: leave it so.
        cfg = { ...EMPTY, ...saved, send: saved.send ?? !!(saved.all || Object.keys(saved.follow || {}).length) };
      } catch { return; }
      if (cfg.token) start();
      if (cfg.chatId && !cfg.keys) { await save({ keys: true }); push(`Agent Pool was updated. ${howTo()}`, { ...menu(), disable_notification: true }); }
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
        demo, bot: cfg.bot, linked: !!cfg.chatId, chatName: cfg.chatName, error, send: cfg.send, all: cfg.all, steps: cfg.steps, alerts: cfg.alerts, prompts: cfg.prompts, control: cfg.control,
        link: cfg.token && !cfg.chatId && code ? `https://t.me/${cfg.bot}?start=${code}` : null,
        chats: getChats().map(c => ({ ...c, where: where(c), label: label(c), followed: followed(c.id) })),
      };
    },
    close() { abort?.abort(); },
  };
}
