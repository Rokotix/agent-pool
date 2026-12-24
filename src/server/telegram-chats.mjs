// The chats as the bot shows them: their names, the list, one that is opened, and the buttons under the text field.

import { cut, inParts, keyOf, quote } from './telegram-text.mjs';
import { prose } from './words.mjs';

const PAGE = 3;                           // turns shown of a chat at a time
const AT_WORK_MS = 10 * 60_000;
export const OFF = 'Writing to agents is off. Turn it on in Agent Pool: Settings → Telegram.';
export const MENU = { chats: 'Chats', exit: 'Exit chat', model: 'Model', mode: 'Mode' };
const clock = at => new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });

export const label = c => [c.project, c.title].filter(Boolean).join(' · ') || c.id.split('/').pop().slice(0, 8);
export const plainLabel = c => label(c).replace(/[*`\n]/g, '');
const heading = c => `**${plainLabel(c)}**\n${[c.agent, c.where].filter(Boolean).join(' · ')}`;

/** @param t the parts of the bot (telegram.mjs) */
export function createChatViews(t) {
  const { link, sent, getChat, getChats, conversation } = t;
  const canWrite = c => link.cfg.control && !c.remote && c.agent === 'Claude';
  const current = () => link.cfg.current && getChat(link.cfg.current);

  /** Shown in the empty text field: where typing goes. */
  function placeholder() {
    const c = link.cfg.control && current();
    return c && canWrite(c) ? `To: ${label(c)}`.slice(0, 64) : '';
  }
  /** The buttons under the text field; sent again when what they say changes. */
  function menu() {
    const { current: open, control } = link.cfg, hint = placeholder();
    const keyboard = [
      [{ text: MENU.chats }, ...(open ? [{ text: MENU.exit }] : [])],
      ...(open && control ? [[{ text: MENU.model }, { text: MENU.mode }]] : []),
    ];
    return { reply_markup: { keyboard, resize_keyboard: true, is_persistent: true, ...(hint ? { input_field_placeholder: hint } : {}) } };
  }

  /** Where the user is writing to, as a line. */
  function writingTo(c) {
    if (canWrite(c)) {
      return `You are in **${plainLabel(c)}**. Everything you type goes there until you pick another in Chats or tap Exit chat.`;
    }
    if (c.remote) return 'This chat runs on another device, so it can only be read here.';
    return c.agent !== 'Claude' ? 'Codex chats can only be read here.' : OFF;
  }
  const sendingText = () => (link.cfg.send ? '' : 'Answers are not sent here now. Turn that on in Agent Pool: Settings → Telegram.\n\n');
  function list() {
    const chats = getChats().slice(0, 30);
    const about = c => [c.agent, c.where, c.id === link.cfg.current ? 'open here' : ''].filter(Boolean).join(', ');
    const button = c => ({ text: `${label(c).slice(0, 80)} (${about(c)})`, callback_data: `o:${keyOf(c.id)}` });
    return {
      text: `${sendingText()}${chats.length ? 'Tap a chat to open it.' : 'No chats are running in the pool right now.'}`,
      reply_markup: { inline_keyboard: chats.map(c => [button(c)]) },
    };
  }

  function unanswered(c, talk) {
    const last = c.active && talk?.turns.at(-1);
    return !!last && !last.answer && !last.stopped && !sent.isOver(c.id, last.at);
  }
  const seenAtWork = id => Date.now() - sent.atWork.get(id) < AT_WORK_MS;

  async function pick(id) {
    await link.save({ current: id });
    t.name.take();
  }
  function showTurn(c, turn, newest) {
    if (turn.user) t.out.push(`**You** · ${clock(turn.at)}\n${quote(cut(prose(turn.user), 1000))}`, {}, c.id);
    if (!turn.answer) return;
    const text = prose(turn.answer);
    inParts(newest ? text : cut(text, 1500)).forEach((p, k) => t.out.push(k ? p : `**${c.agent}**\n${p}`, {}, c.id));
  }
  function statusOf(c, talk, page, skip) {
    if (!page.length) return 'Nothing has been said here yet.';
    if (skip) return 'Earlier messages of this chat.';
    // Without an answer to the last message the agent is still at it.
    if (!unanswered(c, talk)) return page.at(-1).stopped ? 'The last turn was stopped.' : 'This is the latest.';
    return ['Working…', ...talk.steps.map(x => '• ' + x.replace(/[*`]/g, '').slice(0, 160))].join('\n');
  }
  /** Shows a chat as it stands: its last turns, the newest answer in full, and what the agent is doing. */
  async function open(c, skip = 0) {
    if (!skip) await pick(c.id);     // also one that can only be read: typing must not go to the chat before it
    const talk = await conversation(c.id) || { turns: [], steps: [] };
    const end = talk.turns.length - skip, page = talk.turns.slice(Math.max(0, end - PAGE), Math.max(0, end));
    t.out.push(`${heading(c)}${skip ? ' · earlier' : ''}`, {}, c.id);
    page.forEach((turn, i) => showTurn(c, turn, !skip && i === page.length - 1));
    const status = statusOf(c, talk, page, skip);
    const older = talk.turns.length > skip + PAGE && [[{ text: 'Earlier', callback_data: `e:${keyOf(c.id)}:${skip + PAGE}` }]];
    t.out.push(skip ? status : `${status}\n\n${writingTo(c)}`, older ? { reply_markup: { inline_keyboard: older } } : {}, c.id);
  }

  return {
    plainLabel, heading, canWrite, current, menu, writingTo, list, open, pick, seenAtWork, sendingText,
    byKey: key => getChats().find(c => keyOf(c.id) === key),
    isAtWork: async c => seenAtWork(c.id) || unanswered(c, await conversation(c.id)),
    /** The chat that is open here; says so when there is none to change. */
    here() {
      const chat = current();
      if (link.cfg.control && chat) return chat;
      t.out.push(link.cfg.control ? 'Open a chat first: tap **Chats**.' : OFF, menu());
      return null;
    },
    howTo: () => `Use the buttons below. Tap **Chats** to open one${link.cfg.control ? ', then just type to write to it' : ''}.`,
  };
}
