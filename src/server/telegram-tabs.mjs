// Chats that are open in an editor since before messages from Telegram could get in there. Their messages are kept, and go
// in by themselves once the editor has opened the chat again, or it is open nowhere any more.

const LOOK_MS = 2000;
const CLOSED_MS = 10_000;        // an editor that loads its window again has the chat closed for a moment
const FROM_BEFORE = 'Kept for now. This chat has been open in the editor since before Telegram was linked, so nothing can get '
  + 'into it yet. Reload the editor\'s window once (Command Palette: Developer: Reload Window) and your message goes in by itself. '
  + 'After that, messages always go straight in.';

/** @param ready (chat): what is kept for it can go @param notice (chat, text, id) tells the user, with a Stop button */
export function createTabs({ routes, openChats, waiting, ready, notice }) {
  const tabs = new Map();        // chat id -> { chat, closedAt }
  let timer = null, looking = false;

  async function canGo(tab) {
    if (routes.has(tab.chat.id)) return true;
    if (await openChats.state(tab.chat.id) === 'open') tab.closedAt = null;
    else tab.closedAt ??= Date.now();
    return tab.closedAt !== null && Date.now() - tab.closedAt >= CLOSED_MS;
  }
  async function look() {
    if (looking) return;
    looking = true;
    try {
      for (const [id, tab] of tabs) {
        const go = waiting.has(id) && await canGo(tab);
        if (waiting.has(id) && !go) continue;
        tabs.delete(id);
        if (go) ready(tab.chat);
      }
    } finally { looking = false; }
    if (tabs.size) return;
    clearInterval(timer);
    timer = null;
  }
  return {
    has: id => tabs.has(id),
    keep(chat, msg) {
      waiting.keep(chat.id, msg);
      notice(chat, tabs.has(chat.id) ? 'Kept too. It goes in after the one before.' : FROM_BEFORE, chat.id);
      if (!tabs.has(chat.id)) tabs.set(chat.id, { chat, closedAt: null });
      timer ??= setInterval(look, LOOK_MS).unref();
    },
  };
}
