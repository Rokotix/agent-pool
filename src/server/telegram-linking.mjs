// From a token to a bot that is linked to the user's private chat, and back.

import { POOL_COMMANDS } from './telegram-pool.mjs';
import { QUOTA_COMMANDS } from './telegram-quota.mjs';

const TOKEN = /^\d{5,}:[\w-]{30,}$/, NAME_AFTER_MS = 8000;
const COMMANDS = [
  ['chats', 'Open a chat'], ['exit', 'Leave the chat that is open here'], ['model', 'Change the model and effort of this chat'],
  ['mode', 'Choose what the agent may do without asking'], ['stop', 'Stop the work of the agent in the chat that is open here'],
  ['clear', 'Empty only this window; the chat with the agent goes on'], ...QUOTA_COMMANDS, ...POOL_COMMANDS,
];

/** @param t the parts of the bot (telegram.mjs) */
export function createLinking(t) {
  const { link, chats, out, demo } = t;
  const showCommands = () => {
    link.call('setMyCommands', { commands: COMMANDS.map(([command, description]) => ({ command, description })) }).catch(() => {});
  };
  function forget() {
    out.clear();
    t.turns.clear();
    link.error = null;
  }

  return {
    /** A message while no chat is linked: only the one with the code links. */
    async take(m) {
      if (!link.code || m?.chat?.type !== 'private' || m.text !== `/start ${link.code}`) return t.unlinked.answer(m);
      link.code = null;
      link.activeSince = Date.now();
      const chatName = m.from?.username ? '@' + m.from.username : m.from?.first_name || 'Telegram';
      await link.save({ chatId: m.chat.id, chatName, keys: true });
      showCommands();
      const problem = await t.onLinked().then(() => '', e => `\n\nPrompts and messages for agents do not work yet: ${e.message} It is tried again every minute.`);
      out.push(`Linked to Agent Pool.\n\n${chats.howTo()}${problem}`, chats.menu());
    },
    async init() {
      if (demo || !await link.load()) return;
      if (link.cfg.token) t.polling.start();
      setTimeout(t.name.take, NAME_AFTER_MS).unref();      // when the chats are known
      if (!link.cfg.chatId) return;
      if (!link.cfg.keys) {
        await link.save({ keys: true }).catch(() => {});
        out.push(`Agent Pool was updated. ${chats.howTo()}`, { ...chats.menu(), disable_notification: true });
      }
      showCommands();
    },
    /** The settings of Claude Code are in place: prompts and messages work. */
    ready() {
      if (!link.wasOff || !link.cfg.chatId) return;
      link.wasOff = false;
      link.save({}).catch(() => {});
      out.push('New in Agent Pool: you can answer the prompts of agents and write to them from here.');
    },
    async connect(given) {
      if (demo) throw new Error('Demo mode: Telegram is disabled.');
      const token = String(given || '').trim();
      if (!TOKEN.test(token)) throw new Error('That is not a bot token. It looks like 123456789:AAE… and comes from @BotFather.');
      const me = await link.call('getMe', {}, { token }).catch(e => {
        const unknown = e.code === 401 || e.code === 404;
        throw new Error(unknown ? 'Telegram does not know this token. Copy it again from @BotFather.' : e.message);
      });
      const hook = await link.call('getWebhookInfo', {}, { token });
      if (hook.url) throw new Error('This bot is used by another service (it has a webhook). Make a separate bot for Agent Pool.');
      forget();
      await link.renew(token, me.username);
      t.polling.start();
    },
    async disconnect() {
      await t.name.giveBack();
      t.polling.stop();
      link.code = null;
      forget();
      t.prompts.closeAll();
      link.clear();
      t.held.clear();
      t.sent.clear();
      await link.remove();
    },
  };
}
