// Whether the window of an editor can be loaded again: what its chats and agents do now. Whatever runs in it would end.

import { access, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { codexRuns, codexWrites, isUnder, processes, rests } from './chat-process.mjs';
import { titlesOf } from './chat-titles.mjs';

const CODEX_MS = 10 * 60_000;    // a turn without an answer that nothing was heard of for longer is over
const CLAUDE = /^\S*\/claude(\s|$)/;

/** The transcript of a chat the app does not know: in the folder of its project. '' when it has none yet. */
async function lookFor(id) {
  const projects = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
  for (const name of await readdir(projects).catch(() => [])) {
    const file = join(projects, name, `${id}.jsonl`);
    if (await access(file).then(() => true, () => false)) return file;
  }
  return '';
}

/** @param openChats `listed()` gives the open chats, or null @param chats createChats() */
export function createWindowRest({ openChats, chats }) {
  /** Whether Codex is at work in an editor. It would end with the window, and in which window it is, is not known. */
  async function codexWorks() {
    const known = chats.list().filter(c => c.agent === 'Codex' && c.where === 'IDE' && Date.now() - c.lastSeen < CODEX_MS);
    const last = await Promise.all(known.map(async c => c.active || (await chats.conversation(c.id))?.turns.at(-1)));
    return last.some(turn => turn === true || turn && !turn.answer && !turn.stopped);
  }
  return {
    /**
     * @param host the window's process @param all processes()
     * @param own { pid, file }: a chat that is not one of the others, with its transcript
     * @returns { others, othersWork }: its chats, old and new (a tab can hold several, and two can have one name)
     */
    async of(host, all, own = null) {
      const open = (await openChats.listed() || []).filter(o => isUnder(all, o.pid, host));
      const others = await Promise.all(open.filter(o => o.pid !== own?.pid).map(async other => {
        const beside = own?.file ? join(dirname(own.file), `${other.id}.jsonl`) : await lookFor(other.id);
        const file = chats.source(other.id)?.file || beside;
        return { list: other.file, rests: await rests(other, all, file), titles: await titlesOf(file) };
      }));
      return { others, othersWork: codexRuns(all, host) || await codexWrites() || await codexWorks() };
    },
    /** Whether a Claude Code runs in it that is not in the list of open chats, so that nobody knows what it does. */
    async unknown(host, all) {
      const open = await openChats.listed() || [];
      const inList = pid => open.some(o => o.pid === pid || isUnder(all, pid, o.pid));
      return [...all].some(([pid, { line }]) => CLAUDE.test(line) && isUnder(all, pid, host) && !inList(pid));
    },
    /** The windows of an editor that have a chat open: their processes. @param program where it runs from */
    async windows(program, all) {
      const open = await openChats.listed() || [], found = new Set();
      for (const { pid } of open) {
        let at = all.get(pid)?.parent;
        while (all.has(at) && !all.get(at).line.startsWith(program)) at = all.get(at).parent;
        if (all.has(at)) found.add(at);
      }
      return found;
    },
    processes,
  };
}
