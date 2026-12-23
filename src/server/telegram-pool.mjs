// The pool from Telegram: /pool, /accounts, /proxy and /settings. Each answers with one message that is edited while
// the user taps about. Changing something needs the option "Send messages to agents"; reading does not.

import { CHANGES } from './telegram-pool-changes.mjs';
import { VIEWS } from './telegram-pool-views.mjs';
import { cleanError } from './telegram-pool-words.mjs';

export const POOL_COMMANDS = [
  ['pool', 'See the state of the pool'], ['accounts', 'Use, order or turn off accounts'],
  ['proxy', 'Start or stop the proxy'], ['settings', 'Change how accounts are used'],
];
const FIRST = { pool: 'home', accounts: 'accounts', proxy: 'proxy', settings: 'settings' };
const COMMAND = /^\/(pool|accounts|proxy|settings)(?:@\w+)?(?=\s|$)/i;     // not a path, such as /settings/app.js
const MAX_WAITING = 20, MAX_TICKS = 20, MAX_WAIT_S = 30;
const LATE = 'That was sent a while ago, when Agent Pool could not be reached, so nothing was done. Send it again if you still want it.';
const LATE_TAP = 'That tap came in too late, so nothing was done. Tap again if you still want it.';
const CONTROL_OFF = 'Changing things from here is off. Turn it on in Agent Pool: Settings → Telegram → Send messages to agents.';

/** A view as Telegram takes it. `say` is what a tap has done. */
function message({ title, lines, rows, say }, control) {
  const lead = say ? `${say}\n\n` : '';
  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  const body = [...lines, '', !control && CONTROL_OFF, `As of ${time}.`].filter(l => typeof l === 'string').join('\n');
  return {
    text: `${lead}${title}\n${body.replace(/\n{3,}/g, '\n\n')}`.slice(0, 4096).toWellFormed(),
    entities: [{ type: 'bold', offset: lead.length, length: title.length }],
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: rows.filter(r => r.length) },
  };
}

/**
 * @param call a method of the Bot API. chat: the linked chat, or null. control: whether Telegram may change things.
 * @param actions gives what createPoolActions() returns
 */
export function createPoolPanel({ call, chat, control, actions, staleSeconds }) {
  const ticks = new Map();        // message id -> ids of the accounts chosen in it for the stop rule, not yet saved
  let line = Promise.resolve(), waiting = 0;

  // One thing after the other, beside the bot's own work: starting the proxy takes seconds.
  function later(fn) {
    waiting++;
    line = line.then(fn).catch(e => console.error(`Telegram, pool: ${cleanError(e.message)}`)).finally(() => { waiting--; });
  }
  async function send(method, body) {
    try { return await call(method, body); } catch (e) {
      if (e.code !== 0 && !(e.retryAfter <= MAX_WAIT_S)) throw e;
      await new Promise(r => { setTimeout(r, (e.retryAfter || 2) * 1000); });
      return call(method, body);
    }
  }
  /** Edits the message, or sends one when there is none or it was deleted. */
  async function show(to, view) {
    if (!to.chat || to.chat !== chat()) return;
    const body = { chat_id: to.chat, ...message(view, control()) };
    if (to.id) {
      try { return void await send('editMessageText', { ...body, message_id: to.id }); } catch (e) {
        if (/not modified/.test(e.message)) return;
        if (e.code !== 400) throw e;
      }
    }
    const sent = await send('sendMessage', body);
    if (ticks.has(to.id)) ticks.set(sent.message_id, ticks.get(to.id));
  }
  function ticksOf(id, set) {
    if (!ticks.has(id)) ticks.set(id, new Set(set));
    if (ticks.size > MAX_TICKS) ticks.delete(ticks.keys().next().value);
    return ticks.get(id);
  }
  async function open(to, name, arg, say) {
    const s = await actions().overview();
    if (!s.settings) return show(to, { title: 'Agent Pool', lines: ['Its settings could not be read. Look at the app.'], rows: [], say });
    if (name === 'rule') ticks.delete(to.id);       // opened anew: as it is set
    const view = name === 'rule' || name === 'ticks' ? VIEWS.rule(s, control(), arg, ticksOf(to.id, s.settings.stop.accounts))
      : (Object.hasOwn(VIEWS, name) ? VIEWS[name] : VIEWS.home)(s, control(), arg);
    return show(to, { ...view, say: say || view.say });
  }

  async function change(to, verb, key, value) {
    const ctx = { pool: actions(), ticks, progress: title => show(to, { title, lines: ['One moment.'], rows: [] }) };
    try { return await CHANGES[verb][0](ctx, key, value, to.id); } catch (e) { return `Not done: ${cleanError(e.message)}`; }
  }
  async function act(to, data, inTime) {
    const [, verb, key = '', value = ''] = data.split(':');
    // Looked at again here: it may have been unlinked, or the option turned off, while this waited.
    if (to.chat !== chat()) return;
    if (verb === 'v') return open(to, key, value);
    if (!Object.hasOwn(CHANGES, verb)) return open(to, 'home', '', 'That button is from another version of Agent Pool.');
    const say = !inTime ? LATE_TAP : control() ? await change(to, verb, key, value) : 'Nothing was changed.';
    const [view, arg] = CHANGES[verb][1](key, value);
    return open(to, view, arg, say);
  }

  return {
    wants: text => COMMAND.test(text),
    owns: data => String(data || '').startsWith('pool:'),
    command(text, date) {
      const to = { chat: chat() }, view = FIRST[text.match(COMMAND)[1].toLowerCase()];
      if (waiting >= MAX_WAITING) return;
      if (date && Date.now() / 1000 - date > staleSeconds) later(() => send('sendMessage', { chat_id: to.chat, text: LATE }));
      else later(() => open(to, view));
    },
    /** A tap does not say when it was made, but Telegram refuses the answer to an old one. */
    async press(q) {
      const full = waiting >= MAX_WAITING, to = { chat: q.message.chat.id, id: q.message.message_id };
      const answer = { callback_query_id: q.id, ...(full ? { text: 'Still busy. Tap again in a moment.' } : {}) };
      const inTime = await call('answerCallbackQuery', answer).then(() => true, () => false);
      if (!full) later(() => act(to, String(q.data), inTime));
    },
  };
}
