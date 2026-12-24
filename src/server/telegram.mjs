// Telegram: sends the answers of the chats the user follows to their own bot, their steps and quota
// alerts if wanted. Two further things are on for a linked bot: answering an agent's
// prompts (approvals.mjs) and sending messages to agents (deliver.mjs).
//
// The user makes a bot with @BotFather and pastes its token. The app then shows a link with a one-time
// code; the private chat that opens the bot through it is the only one the bot ever talks to. The bot
// polls Telegram, so nothing on this machine is opened to the internet.
//
// This file puts the parts together. Each has its own telegram-*.mjs, and finds the others in `t`.

import { createPrompts } from './approvals.mjs';
import { createButtons } from './telegram-buttons.mjs';
import { createChatViews, label } from './telegram-chats.mjs';
import { createClear } from './telegram-clear.mjs';
import { STALE_S } from './telegram-commands.mjs';
import { createFiles } from './telegram-files.mjs';
import { createFollow } from './telegram-follow.mjs';
import { createHeld } from './telegram-held.mjs';
import { createLink } from './telegram-link.mjs';
import { createLinking } from './telegram-linking.mjs';
import { createMessages } from './telegram-messages.mjs';
import { createModels } from './telegram-models.mjs';
import { createModes } from './telegram-modes.mjs';
import { createName } from './telegram-name.mjs';
import { createOutbox } from './telegram-outbox.mjs';
import { createPolling } from './telegram-polling.mjs';
import { createPoolPanel } from './telegram-pool.mjs';
import { createQuota } from './telegram-quota.mjs';
import { createSent } from './telegram-sent.mjs';
import { createStop } from './telegram-stop.mjs';
import { keyOf, split, tables } from './telegram-text.mjs';
import { createStopButton } from './telegram-tap.mjs';
import { createTurns } from './telegram-turns.mjs';
import { createUnlinked } from './telegram-unlinked.mjs';
import { createUpdates } from './telegram-updates.mjs';

export { filesIn } from './telegram-files.mjs';
export { joined, split, tables, toHtml } from './telegram-text.mjs';

const API = process.env.AP_TELEGRAM_API || 'https://api.telegram.org';
const wait = (ms, signal) => new Promise(r => {
  const timer = setTimeout(r, ms);
  const stop = () => {
    clearTimeout(timer);
    r();
  };
  signal?.addEventListener('abort', stop, { once: true });
});

/** The questions of agents, which are sent at once and not in the queue. */
const promptsOf = ({ out }) => createPrompts({
  say: (text, chat) => split(tables(text)).map(p => out.push(p, {}, chat)).filter(Boolean),
  async file(name, text, chat) {
    out.remember(await out.upload('document', new Blob([text], { type: 'text/plain' }), name, { silent: true }), chat);
  },
  async ask(text, buttons, chat) {
    const m = await out.now('sendMessage', text, buttons.length ? { reply_markup: { inline_keyboard: buttons } } : {});
    out.remember(m, chat);
    return m.message_id;
  },
  edit: out.edit,
});

const clearOf = ({ link, out, chats, prompts, turns, held }) => createClear({
  call: link.call, wait, link: () => link.cfg, say: out.push, askAgain: prompts.askAgain,
  emptied: gone => [prompts.deleted, turns.emptied, held.emptied].forEach(tell => tell(gone)),
  async hint() {
    const c = chats.current(), busy = c && chats.canWrite(c) && await chats.isAtWork(c);
    return busy ? ` The agent of **${chats.plainLabel(c)}** is still at work: /stop stops it.` : '';
  },
});

/** All parts of the bot. The order matters: a part takes those above it when it is made, and those below when it runs. */
function assemble(given) {
  const t = { demo: false, dropWaiting: () => 0, folder: () => null, onLinked: async () => {}, ...given };
  t.link = createLink({ dataDir: t.dataDir, api: API });
  t.sent = createSent();
  t.chats = createChatViews(t);
  t.out = createOutbox({ link: t.link, wait, menu: t.chats.menu });
  t.follow = createFollow(t);
  t.files = createFiles(t);
  t.prompts = promptsOf(t);
  t.quota = createQuota({ overview: t.overview, send: t.out.push, edit: t.out.edit });
  t.panel = createPoolPanel({
    call: t.link.call, chat: () => t.link.cfg.chatId, control: () => t.link.cfg.control, actions: t.pool, staleSeconds: STALE_S,
  });
  t.name = createName(t);
  t.turns = createTurns(t);
  t.model = createModels(t);
  t.modes = createModes(t);
  t.held = createHeld(t);
  t.stop = createStop(t);
  t.clear = clearOf(t);
  t.messages = createMessages(t);
  t.unlinked = createUnlinked({ call: t.link.call });
  t.updates = createUpdates({ failed: e => { t.link.error = e.message; } });
  t.linking = createLinking(t);
  t.polling = createPolling({ link: t.link, wait, take: t.updates.take, onUpdate: onUpdateOf(t) });
  return t;
}
function onUpdateOf(t) {
  const { link, panel } = t, onTap = createButtons(t);
  const stopButton = createStopButton({
    call: link.call, control: () => link.cfg.control, stop: key => t.stop.run(t.chats.byKey(key)?.id), say: t.out.push,
  });
  return async ({ message: m, callback_query: q }) => {
    if (!link.cfg.chatId) return t.linking.take(m);
    if (q) {
      if (q.message?.chat?.id !== link.cfg.chatId) return;
      const own = [panel, stopButton].find(x => x.owns(q.data));
      return own ? own.press(q) : onTap(q);
    }
    if (m?.chat?.id === link.cfg.chatId) await t.messages.onMessage(m);
  };
}

export function createTelegram(given) {
  const t = assemble(given), { link, sent, out, chats, prompts, follow } = t, { plainLabel } = chats;
  const linked = () => !!link.cfg.chatId;

  return {
    prompts, setFollow: follow.set, offer: t.held.offer,
    step: t.turns.step, answer: t.turns.answer, said: t.turns.said,
    sending: sent.sending, queued: sent.queued, turnOver: sent.turnOver, turnEnded: sent.turnEnded,
    runOver: sent.runOver, runEnded: sent.runEnded, editorClosed: sent.editorClosed,
    init: t.linking.init, ready: t.linking.ready, connect: t.linking.connect, disconnect: t.linking.disconnect, close: t.polling.stop,
    get linked() { return linked(); },
    get options() {
      const { prompts: asks, control, alerts } = link.cfg;
      return { prompts: linked() && asks, control: linked() && control, alerts: linked() && alerts };
    },
    /** From the app: any of them. */
    async setOptions(o) {
      const patch = Object.fromEntries(['alerts', 'prompts', 'control'].filter(k => typeof o[k] === 'boolean').map(k => [k, o[k]]));
      if (patch.control === false) t.held.clear();
      await link.save(patch);
    },
    follows: id => linked() && follow.followedSince(id) != null,
    /** Whether the user waits for an answer to something sent from here. */
    awaits: id => sent.since(id) != null,
    /** Asks about one of an agent's prompts; resolves with the hook's answer or null. */
    ask: (chat, { tool, input, signal }) =>
      prompts.ask({ session: chat.id, tool, input, signal, chat: chat.id, label: `${plainLabel(chat)} (${chat.agent})` }),
    alert(line) { if (linked() && link.cfg.alerts) out.push(line); },
    notice(chat, text, cancelId) {
      const stop = cancelId && { reply_markup: { inline_keyboard: [[{ text: 'Stop', callback_data: `x:${keyOf(cancelId)}` }]] } };
      return out.push(`**${plainLabel(chat)}**\n${text}`, stop || {}, cancelId || chat.id);
    },
    modelOf: id => link.cfg.models[id] || null, effortOf: id => link.cfg.efforts[id] || null, modeOf: id => link.cfg.modes[id] || null,
    test() {
      if (!linked()) throw new Error('Link Telegram first.');
      out.push('Test message from Agent Pool.');
    },
    view() {
      const { bot, chatName, send, all, alerts, prompts: asks, control, token } = link.cfg;
      return {
        demo: t.demo, bot, linked: linked(), chatName, error: link.error, send, all, alerts, prompts: asks, control,
        link: token && !linked() && link.code ? `https://t.me/${bot}?start=${link.code}` : null,
        chats: given.getChats().map(c => ({ ...c, label: label(c), followed: follow.chosenSince(c.id) != null })),
      };
    },
  };
}
