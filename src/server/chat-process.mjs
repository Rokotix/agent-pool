// What runs in and beside the process of an open Claude Code chat: whether it can be ended without stopping any work.

import { execFile } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const BETWEEN = 5;
const FRESH_MS = 60_000;         // an agent of the chat wrote something this recently: it is at work

/** Every process of this computer: Map of pid -> { parent, line }. Null when they cannot be listed. One that has ended
 *  and was not cleared away by its parent (<defunct>) does nothing any more, and is left out. */
export async function processes() {
  const list = () => new Promise(done => {
    execFile('ps', ['-axwwo', 'pid=,ppid=,command='], { timeout: 5000, maxBuffer: 3e7 }, (e, out) => done(e ? null : String(out)));
  });
  const out = await list() ?? await list();       // a computer under load can be too slow once
  if (out === null) return null;
  const found = out.split('\n').map(line => line.match(/^\s*(\d+)\s+(\d+)\s+(?!.*<defunct>\s*$)(.+)$/)).filter(Boolean);
  return new Map(found.map(([, pid, parent, line]) => [Number(pid), { parent: Number(parent), line }]));
}
/** Whether a file in a folder was written to a moment ago. */
async function fresh(dir) {
  const names = await readdir(dir).catch(() => []);
  const times = await Promise.all(names.map(name => stat(join(dir, name)).then(s => s.mtimeMs, () => 0)));
  return times.some(at => Date.now() - at < FRESH_MS);
}
/** Whether a process was started by another one, also through some in between, as chats are that go through our program. */
export function isUnder(all, pid, above) {
  for (let i = 0, at = pid; i < BETWEEN; i++) {
    at = all.get(at)?.parent;
    if (at === above) return true;
  }
  return false;
}
/** A command of the agent: a shell given what to run. The one that watches the files for git is Claude Code's own, and stays. */
const isCommand = line => /^(\S*\/)?-?(sh|bash|zsh|fish)\s+(-\S+\s+)*-\w*c\s/.test(line) && !/\sfsmonitor--daemon\s+run\s*$/.test(line);

/** Whether a Codex in an editor's window runs anything. At rest it has no process below it. @param host the window's process */
export const codexRuns = (all, host) => [...all].some(([pid, { line }]) => /(^|[\\/])codex(\.exe)?["\s]/.test(line)
  && isUnder(all, pid, host) && [...all.keys()].some(id => isUnder(all, id, pid)));
/** Whether any Codex of this computer wrote down something just now, also one that does not go through the pool. */
export async function codexWrites() {
  const root = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
  const days = [0, 1].map(ago => {                 // a chat stays in the folder of the day it began
    const d = new Date(Date.now() - ago * 86_400_000);
    return join(root, String(d.getFullYear()), ...[d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')));
  });
  return (await Promise.all(days.map(fresh))).some(Boolean);
}

/** Whether agents that the chat started in the background are at work. @param transcript the chat's own file */
const agentsAtWork = transcript => fresh(join(transcript.replace(/\.jsonl$/, ''), 'subagents'));
/** Whether a chat does nothing at all now. @param open its entry in Claude Code's list @param all processes() */
export async function rests(open, all, transcript) {
  if (!open.idle || [...all.values()].some(p => p.parent === open.pid && isCommand(p.line))) return false;
  return !await agentsAtWork(transcript);
}
