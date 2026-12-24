// Claude Code's own list of the chats that are open on this computer: a file for each process, in the folder `sessions` of
// its settings. Versions before that have none, so whether every running Claude Code is in it is looked at too.

import { execFile } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const WIN = process.platform === 'win32';
/** Where that list is. */
export const sessionsFolder = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'sessions');

/**
 * [{ pid, id, editor, started, began, idle, file, name }], those of processes that ended without tidying up included.
 * Null when there is no such list.
 */
export async function listed() {
  let names;
  try { names = await readdir(sessionsFolder()); } catch { return null; }
  const all = await Promise.all(names.filter(n => /^\d+\.json$/.test(n)).map(async n => await read(n) ?? sleep(50).then(() => read(n))));
  return all.filter(Boolean);
}
const sleep = ms => new Promise(done => { setTimeout(done, ms); });
async function read(name) {
  try {
    const file = join(sessionsFolder(), name);
    const { pid, sessionId, entrypoint, procStart, startedAt, status, name: title } = JSON.parse(await readFile(file, 'utf8'));
    if (!Number.isInteger(pid) || typeof sessionId !== 'string') return null;
    const editor = entrypoint ? /vscode/i.test(entrypoint) : null;
    return { pid, id: sessionId, editor, started: procStart, began: startedAt, idle: status === 'idle', file, name: title };
  } catch { return null; }         // being written, or just gone
}
/** Whether the process is the one in the list, and not a later one with its id. Only macOS writes a time to compare. */
export const isSame = ({ pid, started }) => process.platform !== 'darwin' || !/^\w{3} \w{3} /.test(started || '') || new Promise(done => {
  const env = { ...process.env, TZ: 'UTC', LC_ALL: 'C' };
  const same = (a, b) => Math.abs(Date.parse(`${a} UTC`) - Date.parse(`${b} UTC`)) <= 2000;
  execFile('ps', ['-o', 'lstart=', '-p', String(pid)], { timeout: 5000, env }, (e, out) => done(!e && same(String(out).trim(), started)));
});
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
