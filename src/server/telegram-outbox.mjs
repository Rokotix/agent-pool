// What is sent to the user's chat: in order, and retried while Telegram cannot be reached.

import { toHtml } from './telegram-text.mjs';

const MAX_QUEUE = 100, MAX_MESSAGES = 1000;
const NO_PREVIEW = { link_preview_options: { is_disabled: true } };

/** @param link from createLink() @param wait (ms) @param menu the buttons under the text field */
export function createOutbox({ link, wait, menu }) {
  const { call } = link;
  const queue = [];
  const messages = new Map();           // Telegram message id -> the chat it is about, for replies
  let sending = false;

  const remember = (m, chat) => {
    if (!m?.message_id || !chat) return;
    messages.set(m.message_id, chat);
    if (messages.size > MAX_MESSAGES) messages.delete(messages.keys().next().value);
  };
  /** Sends or edits a formatted message now, as plain text if Telegram does not take the formatting. */
  async function now(method, text, extra = {}) {
    const base = { chat_id: link.cfg.chatId, ...NO_PREVIEW, ...extra };
    try { return await call(method, { ...base, text: toHtml(text), parse_mode: 'HTML' }); } catch (e) {
      if (e.code !== 400 || /not modified/.test(e.message)) throw e;
      return call(method, { ...base, text: text.slice(0, 4096) });
    }
  }

  /** @returns the message; `id` is there once Telegram has it, and `delivered` called; `trying`: is sent; `dropped` takes it back */
  function push(text, extra = {}, chat = null) {
    if (!link.cfg.chatId) return null;
    const m = { text, extra, chat, chatId: link.cfg.chatId, id: null };
    queue.push(m);
    if (queue.length > MAX_QUEUE) queue.shift();
    pump();
    return m;
  }
  async function send(m) {
    // Every message without buttons of its own brings the ones under the text field, in case they were lost.
    const base = { chat_id: m.chatId, ...NO_PREVIEW, ...(m.extra.reply_markup ? {} : menu()), ...m.extra };
    const x = await call('sendMessage', m.plain ? { ...base, text: m.text } : { ...base, text: toHtml(m.text), parse_mode: 'HTML' });
    m.id = x?.message_id;
    return x;
  }
  /** Whether the message is done with. False: it is tried again. */
  async function failed(m, e) {
    if (e.code === 400 && !m.plain) {      // formatting it did not take
      m.plain = true;
      return false;
    }
    link.error = e.code === 403 ? 'The bot is blocked in Telegram. Unblock it to get messages.' : e.message;
    if (e.code >= 400 && e.code < 500 && e.code !== 429) return true;
    await wait((e.retryAfter || 5) * 1000);
    return false;
  }
  async function next(m) {
    if (m.chatId !== link.cfg.chatId || m.dropped) return true;
    try {
      m.trying = send(m);
      remember(await m.trying, m.chat);
      link.error = null;
    } catch (e) { return failed(m, e); }
    return 'sent';
  }
  async function pump() {
    if (sending) return;
    sending = true;
    try {
      while (queue.length && link.cfg.chatId) {
        const m = queue[0], done = await next(m);
        if (done && queue[0] === m) queue.shift();
        if (done === 'sent') m.delivered?.();
      }
    } finally { sending = false; }
  }

  return {
    push, now, remember,
    chatOf: id => messages.get(id),
    knows: id => messages.has(id),
    edit: (id, text, buttons) => now('editMessageText', text, { message_id: id, reply_markup: { inline_keyboard: buttons } }),
    /** @param kind 'photo' or 'document' */
    upload(kind, blob, name, { silent, ...options } = {}) {
      const form = new FormData();
      form.set('chat_id', String(link.cfg.chatId));
      if (silent) form.set('disable_notification', 'true');
      form.set(kind, blob, name);
      return call(kind === 'photo' ? 'sendPhoto' : 'sendDocument', form, options);
    },
    clear() {
      queue.length = 0;
      messages.clear();
    },
  };
}
