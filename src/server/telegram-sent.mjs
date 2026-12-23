// What was sent to agents from Telegram and is not answered yet, and which agents are at work.
//
// A chat written to from Telegram is marked: its answer, and what the agent asks on the way, go to Telegram even when
// the chat is muted or that is turned off. The words are kept until they turn up in the transcript, so that they are
// not taken for something typed on the computer.

import { strip } from './user-lines.mjs';

const UNSEEN_MS = 5 * 60_000;            // words that do not turn up in a chat at rest are given up after this,
const UNSEEN_AT_WORK_MS = 2 * 3600_000;  // and after this where one long step may hold them up
const MAX_CHATS = 200;
const PICTURE = '[image]';

/** Takes one message out of the parts of a line: its pictures, then its text. False when it is not in there. */
function cutOut(parts, { text, images }) {
  const own = [...Array(images).fill(PICTURE), ...(text ? [text] : [])];
  const at = parts.findIndex((_, i) => own.every((x, k) => parts[i + k] === x));
  if (at < 0) return false;
  parts.splice(at, own.length);
  return true;
}

export function createSent() {
  const marks = new Map();       // chat id -> { times, unseen: [{ text, images, at }], taken: when the last was read }
  const atWork = new Map();      // chat id -> when it last did something, by the clock of its transcript
  const endedAt = new Map();     // chat id -> when a turn or a run was last over: what came before is not worked on

  function markOf(id) {
    const m = marks.get(id);
    if (!m) return null;
    const limit = Date.now() - (atWork.has(id) ? UNSEEN_AT_WORK_MS : UNSEEN_MS), all = m.unseen.length;
    m.unseen = m.unseen.filter(w => w.at > limit);
    if (!all || m.unseen.length) return m;
    marks.delete(id);
    return null;
  }
  function keep(map, id, at) {
    const last = Math.max(at, map.get(id) || 0);
    map.delete(id);
    map.set(id, last);
    if (map.size > MAX_CHATS) map.delete(map.keys().next().value);
  }
  const isOver = (id, at) => at <= endedAt.get(id);
  /** It did something then. Lines are read late: one from before the end does not count. */
  const works = (id, at) => { if (!isOver(id, at)) keep(atWork, id, at); };
  /** Nothing up to `at` is worked on any more. */
  function runOver(id, at) {
    keep(endedAt, id, at);
    if (isOver(id, atWork.get(id))) atWork.delete(id);
  }
  /** An answer, a stop, or another end of a turn. One from before the message, or before the agent took it, is not its end. */
  function turnEnded(id, at) {
    const m = markOf(id);
    if (m && !m.unseen.length && Math.max(m.times.at(-1), m.taken) <= at) marks.delete(id);
    if (markOf(id)) keep(endedAt, id, at);      // what was sent is still to be worked on
    else runOver(id, at);
  }

  return {
    atWork, works, isOver, turnEnded, runOver,
    /**
     * A message goes to this chat now. Returns what takes that back when it did not get there. `msg` is null for a run
     * in the background: its line in the transcript says so itself.
     */
    sending(id, msg) {
      const m = markOf(id) || { times: [], unseen: [], taken: 0 }, at = Date.now(), before = atWork.get(id);
      const words = msg && { text: strip(msg.text || ''), images: msg.images?.length || 0, at };
      marks.set(id, m);
      m.times.push(at);
      if (words) m.unseen.push(words);
      keep(atWork, id, at);
      return function undo() {
        m.times.splice(m.times.indexOf(at), 1);
        m.unseen = m.unseen.filter(w => w !== words);
        if (!m.times.length && marks.get(id) === m) marks.delete(id);
        if (atWork.get(id) !== at) return;          // it did something meanwhile
        if (before && !isOver(id, before)) atWork.set(id, before);
        else atWork.delete(id);
      };
    },
    /** The parts of a line of the user that were not sent from here. */
    foreign(id, parts, at) {
      const m = markOf(id), left = [...parts];
      if (!m) return left;
      const unseen = m.unseen.filter(w => !cutOut(left, w));
      if (unseen.length < m.unseen.length) m.taken = at;
      m.unseen = unseen;
      return left;
    },
    /** Since when the user waits for this chat, or null. */
    since: id => markOf(id)?.times[0] ?? null,
    /** What ran in this chat is gone, so nothing sent up to `at` is worked on any more. */
    runEnded(id, at) {
      if (marks.get(id)?.times.at(-1) <= at) marks.delete(id);
      runOver(id, at);
    },
    clear() {
      marks.clear();
      atWork.clear();
      endedAt.clear();
    },
  };
}
