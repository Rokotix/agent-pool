// Claude Code's own list of the chats that are open on this computer: a file for each process, in the folder `sessions` of
// its settings. Versions before that have none, so whether every running Claude Code is in it is looked at too.

import { execFile } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const WIN = process.platform === 'win32';
const folder = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'sessions');

/** [{ pid, id }], those of processes that ended without tidying up included. Null when there is no such list. */
export async function listed() {
  let names;
  try { names = await readdir(folder()); } catch { return null; }
  const all = await Promise.all(names.filter(n => /^\d+\.json$/.test(n)).map(async n => {
    try {
      const { pid, sessionId } = JSON.parse(await readFile(join(folder(), n), 'utf8'));
      return Number.isInteger(pid) && typeof sessionId === 'string' ? { pid, id: sessionId } : null;
    } catch { return null; }         // being written, or just gone
  }));
  return all.filter(Boolean);
}
export const isListed = (all, pid) => all.some(s => s.pid === pid);

const COMMAND = WIN ? ['tasklist', ['/FI', 'IMAGENAME eq claude.exe', '/FO', 'CSV', '/NH']] : ['ps', ['-xo', 'pid=,comm=']];
const PROCESS = WIN ? /^"claude\.exe","(\d+)"/i : /^\s*(\d+)\s+(?:.*\/)?claude\s*$/;
/** The processes of Claude Code that are not in the list. When that cannot be told, one that stands for them. */
export const unlisted = all => new Promise(done => {
  execFile(COMMAND[0], COMMAND[1], { timeout: 5000, windowsHide: true, maxBuffer: 4e6 }, (e, out) => {
    if (e) return done([0]);
    done(String(out).split('\n').map(l => Number(l.match(PROCESS)?.[1])).filter(pid => pid && !isListed(all, pid)));
  });
});
