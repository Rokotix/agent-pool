// Takes a message from Telegram to its chat: into the editor it is open in (routes.mjs), or as the next turn of a
// run in the background (runner.mjs).

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, PROXY_PORT } from './environment.mjs';
import { createOpenChats } from './open-chats.mjs';
import { configuredPort } from './pool-config.mjs';
import { portOpen } from './proxy-status.mjs';
import { CAN_ROUTE, createRoutes } from './routes.mjs';
import { createRunner } from './runner.mjs';
import { joined } from './telegram.mjs';

const RUN_SETTINGS = join(DATA_DIR, 'telegram-run.json');
/** Where the program that Claude Code is started through in an editor finds the app. */
export const ROUTE_SOCK = join(DATA_DIR, 'route.sock');

/** @param wrapTaken () => names of the editors with a process wrapper of the user's own */
export function createDeliver({ chats, telegram, wrapTaken }) {
  let runPort = PROXY_PORT;
  const runner = createRunner({
    settings() {
      writeFileSync(RUN_SETTINGS, JSON.stringify({ env: { ANTHROPIC_BASE_URL: `http://localhost:${runPort}` } }), { mode: 0o600 });
      return RUN_SETTINGS;
    },
  });

  // Chats open in an editor take messages there (route-wrapper.mjs). Opening one there ends what runs in it in the
  // background, once that is done or after a while: two processes in one chat lose messages.
  let movedAt = null;
  const routes = createRoutes({
    sock: ROUTE_SOCK,
    // Something was said in an open chat: looked at now, not at the next round. Claude Code writes it down a moment later.
    moved() {
      if (movedAt) return;
      movedAt = setTimeout(() => {
        movedAt = null;
        if (telegram.linked) chats.scan().catch(() => {});
      }, 400);
    },
    async before(id) {
      for (let i = 0; i < 160 && runner.busy(id); i++) await new Promise(ok => setTimeout(ok, 250));
      if (!runner.busy(id)) return;
      runner.cancel(id);
      for (let i = 0; i < 40 && runner.busy(id); i++) await new Promise(ok => setTimeout(ok, 250));
    },
  });
  const openChats = createOpenChats({ dataDir: DATA_DIR });
  const routed = new Set();    // open chats at work on a message from Telegram: what they ask is asked there too
  const waiting = new Map();   // chat id -> messages sent while it was at work, for its next turn

  /**
   * A message from Telegram. A chat that is open in an editor gets it there, as if typed, also while it is at work.
   * One that is open nowhere goes on in the background. One that is open where it cannot be reached (a terminal) is
   * closed there first, when the user says so (`sure`) and never while it is at work. Throws with what to tell the user.
   */
  async function sendToAgent(chat, msg, sure = false) {
    if (chat.remote) throw new Error('that chat runs on another device, so it can only be read here.');
    const src = chats.source(chat.id);
    if (!src) throw new Error('its transcript is no longer on this computer.');
    if (src.kind !== 'claude') throw new Error('Codex chats can only be read here. Claude Code chats take messages.');
    if (routes.has(chat.id)) {
      routed.add(chat.id);
      telegram.fromHere(chat.id, msg.text);
      const { busy } = await routes.send(chat.id, msg);
      await telegram.expectAnswer(chat.id);
      return telegram.notice(chat, busy ? 'Sent. The agent is at work and reads it at its next step.' : 'Working on it.', chat.id);
    }
    if (runner.busy(chat.id)) {
      waiting.set(chat.id, [...(waiting.get(chat.id) || []), msg]);
      return telegram.notice(chat, 'It is still working. This is sent as soon as it has answered.');
    }
    const port = await configuredPort();
    if (!port || !(await portOpen(port))) throw new Error('the proxy is off.');
    const state = await openChats.state(chat.id);
    if (!sure && (state === 'open' || (state === 'unknown' && !src.oneOff))) return askFirst(chat, msg, state);
    if (state === 'open' && !(await openChats.close(chat.id))) {
      throw new Error('it could not be closed on the computer. Close it there and send this again.');
    }
    const taken = state !== 'closed' && !src.oneOff;
    runPort = port;
    telegram.fromHere(chat.id, msg.text);
    runInBackground(chat, msg, src.cwd);
    await telegram.expectAnswer(chat.id);
    const history = chat.where === 'IDE' ? ' from the chat history of your editor, or' : '';
    const back = `\n\nBack at the computer, open this chat again${history} with:\n\`claude --resume ${chat.id}\``;
    telegram.notice(chat, `Working on it.${taken ? back : ''}`, chat.id);
  }

  /** The chat is open, or may be, where Telegram cannot reach it: the user decides, unless it is at work. */
  async function askFirst(chat, msg, state) {
    const last = (await chats.conversation(chat.id))?.turns.at(-1);
    if (state === 'open' && chat.where === 'IDE' && CAN_ROUTE && !wrapTaken().length) {
      throw new Error('this chat was opened in the editor before Telegram could reach it. Close its tab and open it again, '
        + 'or reload the window, then send this again. That is needed only once.');
    }
    if (state === 'open' && last && !last.answer && !last.stopped) {
      throw new Error('the agent is at work in this chat on the computer, where Telegram cannot write to it. '
        + 'Nothing was stopped. Send this again when it has answered.');
    }
    return telegram.offer(chat, msg, { open: state === 'open' });
  }

  function runInBackground(chat, msg, cwd) {
    runner.run({
      session: chat.id, cwd, text: msg.text, images: msg.images,
      model: telegram.modelOf(chat.id), effort: telegram.effortOf(chat.id), mode: telegram.modeOf(chat.id),
      onEnd({ error, cancelled }) {
        if (error) telegram.notice(chat, `${error}`);
        else if (cancelled) telegram.notice(chat, 'Stopped.');
        const next = waiting.get(chat.id);
        waiting.delete(chat.id);
        // The answer goes out before the next turn begins.
        chats.scan().catch(() => {}).then(async () => {
          if (!next || !telegram.options.control) return;
          try { await sendToAgent(chat, joined(next)); } catch (e) { telegram.notice(chat, `Not sent: ${e.message}`); }
        });
      },
    });
  }

  function cancelRun(id) {
    if (!id) return false;
    if (runner.cancel(id)) return true;
    return routes.interrupt(id);
  }

  return { sendToAgent, cancelRun, routed, routes, runner, openChats };
}
