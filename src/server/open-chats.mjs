// Which process each Claude Code chat on this computer is open in.
//
// Two processes writing one session lose messages, so before a message from Telegram continues a chat
// (runner.mjs) the app has to know that it is not open elsewhere, or close it there when the user says so.
// Claude Code runs our SessionStart and Stop hooks in the background; a small script reports the session
// and the process it runs in, and ends.

import { chmod, readFile, rename, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { isListed, isSame, listed, unlisted } from './open-sessions.mjs';

export const OPEN_PATH = '/hooks/agent-pool-open';
const WIN = process.platform === 'win32', MAX = 300;

const SH = conf => `#!/bin/sh
# Written by Agent Pool (Settings > Telegram): says which chat is open where.
command -v curl >/dev/null 2>&1 && curl -s -m 5 -o /dev/null -K '${conf.replace(/'/g, "'\\''")}' -H "x-pid: $PPID" --data-binary @-
exit 0
`;
const PS = (url, secret) => `# Written by Agent Pool (Settings > Telegram): says which chat is open where.
try {
  $parent = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId
  $ms = New-Object IO.MemoryStream; [Console]::OpenStandardInput().CopyTo($ms); $body = $ms.ToArray()
  $q = [Net.WebRequest]::Create('${url}'); $q.Method = 'POST'; $q.Timeout = 5000; $q.Proxy = $null
  $q.Headers.Add('Authorization', 'Bearer ${secret}'); $q.Headers.Add('x-pid', "$parent")
  $q.ContentLength = $body.Length; $s = $q.GetRequestStream(); $s.Write($body, 0, $body.Length); $s.Close()
  $q.GetResponse().Close()
} catch { }
exit 0
`;

/** Writes the script and returns the hooks' entry for Claude Code's settings. */
export async function openEntry({ dir, port, secret }) {
  const url = `http://127.0.0.1:${port}${OPEN_PATH}`, file = join(dir, WIN ? 'telegram-open.ps1' : 'telegram-open.sh');
  if (WIN) await writeFile(file, '\ufeff' + PS(url, secret));
  else {
    // In a file of its own: arguments can be read by other users of the computer.
    const conf = join(dir, 'telegram-open.conf');
    const lines = [`url = "${url}"`, `header = "Authorization: Bearer ${secret}"`, 'header = "content-type: application/json"'];
    await writeFile(conf, lines.join('\n') + '\n', { mode: 0o600 });
    await writeFile(file, SH(conf), { mode: 0o700 });
    await chmod(file, 0o700);
  }
  const run = WIN
    ? { command: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file] }
    : { command: '/bin/sh', args: [file] };
  return { hooks: [{ type: 'command', ...run, async: true, timeout: 20 }] };
}

const alive = pid => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};
/** The program a process runs. Process ids are reused, so this is looked at before one is stopped. */
const nameOf = pid => new Promise(res => {
  const [cmd, args] = WIN ? ['tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH']] : ['ps', ['-o', 'stat=,comm=', '-p', String(pid)]];
  // Z: it has ended, and only its parent has not taken note yet.
  execFile(cmd, args, { timeout: 5000, windowsHide: true }, (e, out) => res(e || (!WIN && /^\s*Z/.test(out)) ? '' : String(out)));
});
const isClaude = async pid => alive(pid) && /claude/i.test(await nameOf(pid));

export function createOpenChats({ dataDir }) {
  const FILE = join(dataDir, 'telegram-open.json');
  let at = null;               // session id -> process id; kept over restarts of the app
  let saving = Promise.resolve();
  const load = async () => at ??= new Map(await readFile(FILE, 'utf8').then(JSON.parse).catch(() => []));
  const write = async () => {
    await writeFile(FILE + '.tmp', JSON.stringify([...at]), { mode: 0o600 });
    await rename(FILE + '.tmp', FILE);
  };

  async function inList(id, all) {
    for (const s of all) if (s.id === id && await isClaude(s.pid) && await isSame(s)) return s;
    return null;
  }
  /** Asks a process to end, and waits for it. */
  async function end(pid) {
    try { process.kill(pid, 'SIGTERM'); } catch { return false; }
    for (let i = 0; i < 30; i++) {
      await new Promise(r => setTimeout(r, 250));
      if (!await isClaude(pid)) return true;
    }
    return false;
  }
  /** The process a chat is open in, or null: as Claude Code lists it itself, else as our hooks reported it. */
  async function openIn(id) {
    const all = await listed() || [];
    const found = await inList(id, all);
    if (found) return found.pid;
    const pid = (await load()).get(id);
    return pid && !isListed(all, pid) && await isClaude(pid) ? pid : null;
  }

  return {
    async report(id, pid) {
      pid = Number(pid);
      if (!/^[0-9a-f-]{36}$/i.test(id) || !Number.isInteger(pid) || pid < 2) return;
      await load();
      // A process has one chat open: after /clear or /resume the one before is no longer in it.
      for (const [other, p] of at) if (p === pid && other !== id) at.set(other, 0);
      at.delete(id);
      at.set(id, pid);
      if (at.size > MAX) at.delete(at.keys().next().value);
      saving = saving.then(write).catch(() => {});
    },
    /** 'open', 'closed', or 'unknown' when nothing tells. */
    async state(id) {
      if (await openIn(id)) return 'open';
      if ((await load()).has(id)) return 'closed';
      const all = await listed();
      return all && !(await unlisted(all)).length ? 'closed' : 'unknown';
    },
    /** Whether an open chat is open in an editor. Null when the list does not tell. */
    inEditor: async id => (await inList(id, await listed() || []))?.editor ?? null,
    listed,
    /** Its entry in the list of Claude Code, while it is open: { pid, idle, file, name }. Else null. */
    listing: async id => inList(id, await listed() || []),
    /** Ends every process an open chat is open in. False when one does not end. */
    async close(id) {
      for (let pid = await openIn(id); pid; pid = await openIn(id)) if (!await end(pid)) return false;
      return true;
    },
  };
}
