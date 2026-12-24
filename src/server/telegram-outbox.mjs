// What is sent to the user's chat: in order, and retried while Telegram cannot be reached.

import { within } from './telegram-link.mjs';
import { richOf } from './telegram-rich.mjs';
import { toHtml } from './telegram-text.mjs';

const MAX_QUEUE = 100, MAX_MESSAGES = 1000;
const NO_PREVIEW = { link_preview_options: { is_disabled: true } };

/** @param link from createLink() @param wait (ms) @param menu (chat) the buttons under the text field
 *  @param topics gives createTopics() @param bare (text, chat): without the name of the chat, which its topic has */
export function createOutbox({ link, wait, menu, topics, bare }) {
  const { call } = link;
  const queue = [];
  const messages = new Map();           // Telegram message id -> the chat it is about, for replies
  let sending = false;

  const remember = (m, chat) => {
    if (!m?.message_id || !chat) return;
    messages.set(m.message_id, chat);
    if (messages.size > MAX_MESSAGES) messages.delete(messages.keys().next().value);
  };
  const threaded = thread => (thread ? { message_thread_id: thread } : {});
  const rich = html => ({ rich_message: { html } });
  /** Where a message about a chat goes: its topic, or that of what is being answered. */
  const placeOf = async (chat, given) => (chat && await topics().of(chat)) || given;

  /** Sends or edits a formatted message now, as plain text if Telegram does not take the formatting. */
  async function now(method, given, { html, ...extra } = {}, chat = null) {
    const on = topics().on(), thread = method === 'editMessageText' ? null : await placeOf(chat);
    const text = on && chat ? bare(given, chat) : given;
    const base = { chat_id: link.cfg.chatId, ...threaded(thread), ...extra };
    if (on) {
      const as = method === 'sendMessage' ? 'sendRichMessage' : method;
      try { return await call(as, { ...base, ...rich(html ? bare(html, chat) : richOf(text)) }); } catch (e) {
        if (chat && await topics().lost(e, chat)) return now(method, given, { html, ...extra }, chat);
        if (![400, 404].includes(e.code) || /not modified/.test(e.message)) throw e;
      }
    }
    Object.assign(base, NO_PREVIEW);
    try { return await call(method, { ...base, text: toHtml(text), parse_mode: 'HTML' }); } catch (e) {
      if (e.code !== 400 || /not modified/.test(e.message)) throw e;
      return call(method, { ...base, text: text.slice(0, 4096) });
    }
  }

  /** @param extra what Telegram takes, and `html`, how the whole of it reads where there are topics
   *  @returns the message; `id` is there once Telegram has it, and `delivered` called; `trying`: is sent; `dropped` takes it back */
  function push(text, { html, ...extra } = {}, chat = null) {
    if (!link.cfg.chatId) return null;
    const m = { text, html, extra, chat, chatId: link.cfg.chatId, id: null, thread: within.getStore() };
    queue.push(m);
    if (queue.length > MAX_QUEUE) queue.shift();
    within.run(null, pump);            // what is answered now is only where this one goes
    return m;
  }
  async function send(m) {
    // Every message without buttons of its own brings the ones under the text field, in case they were lost.
    const on = topics().on(), thread = await placeOf(m.chat, m.thread), text = on && thread && m.chat ? bare(m.text, m.chat) : m.text;
    const base = { chat_id: m.chatId, ...threaded(thread), ...(m.extra.reply_markup ? {} : menu(thread && m.chat)), ...m.extra };
    const x = await (on && !m.old ? call('sendRichMessage', { ...base, ...rich(m.html ?? richOf(text)) })
      : call('sendMessage', { ...base, ...NO_PREVIEW, ...(m.plain ? { text } : { text: toHtml(text), parse_mode: 'HTML' }) }));
    m.id = x?.message_id;
    return x;
  }
  /** Whether the message is done with. False: it is tried again. */
  async function failed(m, e) {
    if (m.chat && await topics().lost(e, m.chat)) return false;         // to a new topic
    if ([400, 404].includes(e.code) && topics().on() && !m.old) {       // a kind of message it did not take
      m.old = true;
      return false;
    }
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
    async upload(kind, blob, name, { silent, chat, ...options } = {}) {
      const form = new FormData();
      const thread = await placeOf(chat);
      form.set('chat_id', String(link.cfg.chatId));
      if (thread) form.set('message_thread_id', String(thread));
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
