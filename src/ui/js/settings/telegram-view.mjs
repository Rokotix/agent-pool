// The markup of Settings, Telegram: linking a bot, then what is sent and what may be done from there.
// `t` is the answer of /api/telegram.

import { esc } from '../base/dom.mjs';
import { state } from '../base/pool-state.mjs';
import { fmtAgo } from '../base/text-format.mjs';

const hint = text => `<p class="shint" style="margin-top:12px">${text}</p>`;
const errorBox = t => (t.error ? `<div class="callout warn" style="margin:0 0 12px">${esc(t.error)}</div>` : '');

// Said before a bot is linked: what it will be able to do, and which settings are changed for that.
const EDITOR_SETTING = ` and sets claudeCode.claudeProcessWrapper in the editors connected to it, so that messages reach the chat that is
  open there. On macOS and Linux a small extension of Agent Pool is added to them: it opens a chat that was open before
  once more, when you write to it. While that setting is in place, the extension does not let you delete sessions from its list, let Claude read
  your terminal output, or dictate to it`;
const beforeLinking = t => `Once linked, you can also answer the prompts of agents and write to them from Telegram. What you write is run
  by Claude Code on this computer; what your own rules do not allow is asked for in Telegram first. For this Agent Pool adds
  hooks to ~/.claude/settings.json${t.setsEditors ? EDITOR_SETTING : ''}. Copies are kept, and all of it is removed when you
  disconnect. <b>Whoever controls your Telegram account can do the same</b>, so turn on two-step verification there.`;

const tokenView = t => `<ol class="tgsteps">
    <li>In Telegram, open <a href="https://t.me/BotFather" target="_blank" rel="noopener noreferrer">@BotFather</a>
      and send <b>/newbot</b>.</li>
    <li>Copy the token it gives you and paste it here.</li></ol>
  <div class="tgrow"><input id="tgToken" type="password" placeholder="123456789:AAE…" autocomplete="off" aria-label="Bot token">
    <button class="primary" data-tg="connect">Connect</button></div>
  ${hint(`Once linked, the answers of all chats in the pool are sent to your own bot; you can choose which, or turn it off.
    They leave this computer and pass through Telegram's servers, code included.`)}
  ${hint(beforeLinking(t))}`;

const waitingView = t => `<div class="rm-status"><span class="spin"></span>
    <span>Waiting for you to open <b>@${esc(t.bot)}</b> with this link and press Start</span></div>
  <div class="tgrow" style="margin-top:12px"><button class="primary" data-tg="open">Open Telegram</button>
    <button data-tg="copy">Copy link</button><span class="spacer"></span>
    <button class="ghost" data-tg="disconnect">Cancel</button></div>
  ${hint(`The link is needed: opening the bot by hand and pressing Start is not enough.
    Telegram on your phone? Send yourself the link and open it there.
    Only the first person to use it is linked.`)}`;

// A row with a switch. `attribute` says which one it is.
const switchRow = (t, { title, note, attribute, on, label = title, more = '', tip = '' }) =>
  `<div class="tgchat" ${more}><div><b ${tip}>${title}</b><small>${note}</small></div>
    <label class="switch"><input type="checkbox" ${attribute} aria-label="${label}" ${on ? 'checked' : ''} ${t.demo ? 'disabled' : ''}>
      <span></span></label></div>`;

function chatRow(t, c) {
  const title = esc(c.label), facts = [c.agent, c.where, c.active ? 'active' : fmtAgo(c.lastSeen)];
  return switchRow(t, {
    title,
    tip: `title="${title}"`,
    note: esc(facts.filter(Boolean).join(' · ')),
    attribute: `data-tgf="${esc(c.id)}"`,
    label: `Follow ${title}`,
    on: c.followed,
  });
}
function chatRows(t) {
  const none = state?.up ? 'No chats yet. A chat shows up after its first message through the pool.' : 'The proxy is off.';
  return t.chats.map(c => chatRow(t, c)).join('') || `<div class="rempty">${none}</div>`;
}
const optionRow = (t, key, title, note) => switchRow(t, { title, note, attribute: `data-tgo="${key}"`, on: t[key] });

function statusRow(t) {
  const off = t.demo ? 'disabled' : '', who = t.linked ? `@${esc(t.bot)} → ${esc(t.chatName)}` : 'Not linked (demo)';
  return `<div class="rm-status"><span class="statusdot ${t.linked ? 'up' : ''}"></span><span>${who}</span><span class="spacer"></span>
    <button class="ghost" data-tg="test" ${off}>Send test</button>
    <button class="danger" data-tg="disconnect" ${off}>Disconnect</button></div>`;
}
function sendRow(t) {
  let note = 'Off. Nothing is sent';
  if (t.send) note = t.all ? 'Every finished answer is sent to your bot' : 'Answers of the chats chosen below are sent';
  const more = 'style="margin-top:12px"';
  return switchRow(t, { title: 'Send answers to Telegram', note, attribute: 'data-tgsend', on: t.send, more });
}
const allRow = t => switchRow(t, {
  title: 'All chats', note: 'New ones too', attribute: 'data-tgall', label: 'Follow all chats', on: t.send && t.all,
});

const ABOUT_CHATS = `You get the final answer of each turn. In Telegram, /chats opens a chat and /exit leaves it.
  For no sound, mute the bot in Telegram. Chats on your other devices show up after their first message through remote access.`;
const IN_EDITOR = `A chat open in VS Code or a similar editor gets it right there,
  even while the agent is working. One that was open before you linked Telegram is opened again there by itself first, once its agent
  has finished and you are not using the editor. For a chat in the side bar the whole window is loaded again, once no agent in it is at work.
  Text you had typed there without sending it is lost.
  On Windows, reload the editor's window for such a chat instead.
  A chat open in a terminal cannot be reached there, so you are asked to close it first.`;
const NOT_IN_EDITOR = `On this computer a message cannot get into a chat that is open, in VS Code or in a terminal:
  that chat has to be closed first, and you are asked before it is. Messages to closed chats work.`;
const aboutControl = t => `Whoever controls your Telegram account can do this too, so turn on two-step verification in Telegram.
  Pick a chat in Telegram and type, or send a picture. ${t.reachesEditors ? IN_EDITOR : NOT_IN_EDITOR}`;
// The program for editors was there but would not run, most often because antivirus took it away.
const editorProblem = t => (t.editorProblem ? `<div class="callout warn" style="margin:12px 0 0">
  <b>Not working:</b> ${esc(t.editorProblem)} Until then a chat open in an editor has to be closed before a message
  can go into it.</div>` : '');

const setupProblem = t => (t.setupProblem ? `<div class="callout warn" style="margin:12px 0 0">
  <b>Not working yet:</b> ${esc(t.setupProblem)} Agent Pool tries again every minute.</div>` : '');

const linkedView = t => `${statusRow(t)}${sendRow(t)}
  <h4 class="shead">Chats in the pool</h4>
  ${allRow(t)}${chatRows(t)}${hint(ABOUT_CHATS)}
  <h4 class="shead">Also send</h4>
  ${optionRow(t, 'alerts', 'Quota alerts', 'Nearly out, out and reset, with the account name')}
  <h4 class="shead">Control from Telegram</h4>
  <p class="shint">You can answer permission prompts and questions, and send messages to agents: Claude Code on this computer only.</p>
  ${setupProblem(t)}${editorProblem(t)}${hint(aboutControl(t))}`;

export function telegramHtml(t) {
  if (t.linked || t.demo) return errorBox(t) + linkedView(t);
  return errorBox(t) + (t.bot ? waitingView(t) : tokenView(t));
}
