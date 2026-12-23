// Takes a message from Telegram to its chat: into the editor it is open in (routes.mjs), or as the next turn of a
// run in the background (runner.mjs). One at a time for each chat, in the order they were sent: two processes in one
// chat lose messages.

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createOpenChats } from './open-chats.mjs';
import { CAN_ROUTE, createRoutes } from './routes.mjs';
import { createRunner } from './runner.mjs';
import { createWaiting } from './telegram-waiting.mjs';
import { joined } from './telegram.mjs';

const MOVED_MS = 400;          // Claude Code writes down what was said a moment after saying it
const ENDED_MS = 2000;         // by then the answer of a turn that is over is in the transcript too
const RUN_POLL_MS = 250, RUN_ENDS_POLLS = 160, RUN_STOPS_POLLS = 40;
const OFF = 'writing to agents is off. Turn it on in Agent Pool: Settings → Telegram.';

/**
 * @param dataDir    where the socket and the settings of runs are kept
 * @param chats      createChats()
 * @param telegram   createTelegram(), used only once a message or an event comes
 * @param proxyPort  async () => the proxy's port, null while it is off
 * @param wrapTaken  () => names of the editors with a process wrapper of the user's own
 */
export function createDeliver({ dataDir, chats, telegram, proxyPort, wrapTaken }) {
  const RUN_SETTINGS = join(dataDir, 'telegram-run.json'), sock = join(dataDir, 'route.sock');
  const lines = new Map();     // chat id -> the last thing to do in it
  const waiting = createWaiting();
  let runPort = null, movedAt = null, era = 0;

  const runner = createRunner({
    settings() {
      writeFileSync(RUN_SETTINGS, JSON.stringify({ env: { ANTHROPIC_BASE_URL: `http://localhost:${runPort}` } }), { mode: 0o600 });
      return RUN_SETTINGS;
    },
  });
  const scan = () => telegram.linked ? chats.scan().catch(() => {}) : Promise.resolve();
  // A look that is under way may have begun before the last words were written.
  const scanAfresh = () => scan().then(scan);
  async function runEnds(id, polls) {
    for (let i = 0; i < polls && runner.busy(id); i++) await new Promise(ok => setTimeout(ok, RUN_POLL_MS));
    return !runner.busy(id);
  }
  const routes = createRoutes({
    sock,
    // Something was said in an open chat: looked at soon, not at the next round.
    moved() {
      movedAt ??= setTimeout(() => {
        movedAt = null;
        scan();
      }, MOVED_MS);
    },
    // A turn can end without an answer or a word about it.
    ended(id) {
      const at = Date.now();
      setTimeout(() => scanAfresh().then(() => telegram.turnEnded(id, at)), ENDED_MS).unref();
    },
    closed: id => telegram.runEnded(id, Date.now()),
    // Opening a chat in the editor ends what runs in it in the background, once that is done or after a while.
    async before(id) {
      if (await runEnds(id, RUN_ENDS_POLLS)) return;
      runner.cancel(id);
      await runEnds(id, RUN_STOPS_POLLS);
    },
  });
  const openChats = createOpenChats({ dataDir });

  /** Does things in a chat one after the other. `run` gets the way of its `n` messages. Rejects as `run` does. */
  function inLine(id, n, run) {
    const started = era, way = waiting.setOut(id, n);
    const mine = (lines.get(id) || Promise.resolve()).then(() => {
      if (started !== era || !telegram.options.control) throw new Error(OFF);
      return run(way);
    }).finally(way.arrived);
    const settled = mine.catch(() => {}).then(() => { if (lines.get(id) === settled) lines.delete(id); });
    lines.set(id, settled);
    return mine;
  }

  async function intoEditor(chat, msg, way) {
    way.arrived();
    const undo = telegram.sending(chat.id, msg);
    let busy;
    try {
      ({ busy } = await routes.send(chat.id, msg));
    } catch (e) {
      undo();
      throw e;
    }
    telegram.notice(chat, busy ? 'Sent. The agent is at work and reads it at its next step.' : 'Working on it.', chat.id);
  }

  function later(chat, msg, way) {
    way.arrived();
    waiting.keep(chat.id, msg);
    telegram.notice(chat, 'It is still working. This is sent as soon as it has answered.');
  }

  /** The chat is open, or may be, where Telegram cannot reach it: the user decides, unless it is at work. */
  async function askFirst(chat, msg, state, way) {
    if (state === 'open' && chat.where === 'IDE' && CAN_ROUTE && !wrapTaken().length) {
      throw new Error('this chat was opened in the editor before Telegram could reach it. Close its tab and open it again, '
        + 'or reload the window, then send this again. That is needed only once.');
    }
    const last = (await chats.conversation(chat.id))?.turns.at(-1);
    if (state === 'open' && last && !last.answer && !last.stopped) {
      throw new Error('the agent is at work in this chat on the computer, where Telegram cannot write to it. '
        + 'Nothing was stopped. Send this again when it has answered.');
    }
    if (!way.dropped) telegram.offer(chat, msg, { open: state === 'open' });
  }

  function inBackground(chat, msg, cwd) {
    const undo = telegram.sending(chat.id, null);
    try {
      runner.run({
        session: chat.id, cwd, text: msg.text, images: msg.images,
        model: telegram.modelOf(chat.id), effort: telegram.effortOf(chat.id), mode: telegram.modeOf(chat.id),
        onEnd: how => ended(chat, how),
      });
    } catch (e) {
      undo();
      throw e;
    }
  }

  function ended(chat, { error, cancelled }) {
    const at = Date.now();
    if (error) telegram.notice(chat, error);
    else if (cancelled) telegram.notice(chat, 'Stopped.');
    telegram.runOver(chat.id, at);         // at once; that its answer is waited for ends only when it was read
    // The answer goes out before the next turn begins.
    const answered = scanAfresh().then(() => telegram.runEnded(chat.id, at));
    if (!waiting.has(chat.id)) return;
    inLine(chat.id, 0, async way => {
      await answered;
      const next = waiting.take(chat.id, way);      // only now: they may have been dropped meanwhile
      if (next.length) await pass(chat, joined(next), false, way);
    }).catch(e => telegram.notice(chat, `Not sent: ${e.message}`));
  }

  async function pass(chat, msg, sure, way) {
    if (way.dropped) return;
    if (chat.remote) throw new Error('that chat runs on another device, so it can only be read here.');
    const src = chats.source(chat.id);
    if (!src) throw new Error('its transcript is no longer on this computer.');
    if (src.kind !== 'claude') throw new Error('Codex chats can only be read here. Claude Code chats take messages.');
    if (routes.has(chat.id)) return intoEditor(chat, msg, way);
    if (runner.busy(chat.id)) return later(chat, msg, way);
    const port = await proxyPort();
    if (!port) throw new Error('the proxy is off.');
    const state = await openChats.state(chat.id);
    if (!sure && (state === 'open' || (state === 'unknown' && !src.oneOff))) return askFirst(chat, msg, state, way);
    if (way.dropped) return;
    if (state === 'open' && !(await openChats.close(chat.id))) {
      throw new Error('it could not be closed on the computer. Close it there and send this again.');
    }
    // Looked at again, with nothing in between: it may have been opened, or turned off or dropped, while this waited.
    if (way.dropped) return;
    if (routes.has(chat.id)) return intoEditor(chat, msg, way);
    if (!telegram.options.control) throw new Error(OFF);
    if (runner.busy(chat.id)) return later(chat, msg, way);
    runPort = port;
    way.arrived();
    inBackground(chat, msg, src.cwd);
    const history = chat.where === 'IDE' ? ' from the chat history of your editor, or' : '';
    const back = `\n\nBack at the computer, open this chat again${history} with:\n\`claude --resume ${chat.id}\``;
    telegram.notice(chat, `Working on it.${state !== 'closed' && !src.oneOff ? back : ''}`, chat.id);
  }

  return {
    /**
     * A message from Telegram. A chat that is open in an editor gets it there, as if typed, also while it is at work.
     * One that is open nowhere goes on in the background. One that is open where it cannot be reached (a terminal) is
     * closed there first, when the user says so (`sure`) and never while it is at work. Rejects with what to tell them.
     */
    async sendToAgent(chat, msg, sure = false) {
      if (!telegram.options.control) throw new Error(OFF);
      return inLine(chat.id, 1, way => pass(chat, msg, sure, way));
    },
    cancelRun: id => !!id && (runner.cancel(id) || routes.interrupt(id)),
    /** Forgets the messages for this chat that no agent has yet. Returns how many there were. */
    dropWaiting: waiting.drop,
    /** Writing to agents was turned off, or the bot disconnected: what runs is stopped, what waits is dropped. */
    stop() {
      era++;
      waiting.dropAll();
      runner.close();
    },
    routes, runner, openChats, sock,
  };
}
