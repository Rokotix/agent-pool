// Runs a message from Telegram as a turn of a Claude Code chat: `claude -p --resume`, through the pool.
//
// Two processes writing one session lose messages, and a chat may be open in a terminal or an IDE. So a
// message to such a chat starts a copy of it (--fork-session) with everything said so far, and later
// messages go on in that copy, which only this uses. Permission mode is always "default": what the
// user's own rules do not allow is asked for in Telegram (approvals.mjs), or refused.

import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

const WIN = process.platform === 'win32';

export function findClaude() {
  const home = homedir(), bin = WIN ? 'claude.exe' : 'claude';
  const dirs = [...(process.env.PATH || '').split(delimiter), join(home, '.local', 'bin'), join(home, '.claude', 'local'), ...(WIN ? [] : ['/opt/homebrew/bin', '/usr/local/bin'])];
  for (const d of dirs) if (d && existsSync(join(d, bin))) return join(d, bin);
  // The IDE extension brings its own.
  for (const e of ['.vscode', '.cursor', '.windsurf', '.vscode-insiders', '.vscode-oss', '.antigravity']) {
    const root = join(home, e, 'extensions');
    let names = []; try { names = readdirSync(root).filter(n => n.startsWith('anthropic.claude-code-')); } catch { continue; }
    for (const n of names.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))) {
      const f = join(root, n, 'resources', 'native-binary', bin);
      if (existsSync(f)) return f;
    }
  }
  return null;
}

// Not ours to pass on: this app may itself have been started from an agent's terminal.
function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k === 'ELECTRON_RUN_AS_NODE' || k === 'CLAUDECODE' || /^CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION_ID)$/.test(k)) delete env[k];
  return env;
}

/** @param settings () => what --settings gets: the pool's address, and the hook when it is not installed. */
export function createRunner({ settings }) {
  const running = new Map();   // session id -> child

  function run({ session, fork, cwd, text, onSession, onEnd }, accountSwitch = false) {
    const bin = findClaude();
    if (!bin) throw new Error('Claude Code is not installed on this computer.');
    if (!cwd || !existsSync(cwd)) throw new Error('The folder of that chat is gone.');
    const args = ['-p', '--resume', session, ...(fork ? ['--fork-session'] : []), '--output-format', 'stream-json', '--verbose', '--permission-mode', 'default',
      ...(accountSwitch ? ['--allow-account-switch'] : [])];
    args.push('--settings', settings());
    const child = spawn(bin, args, { cwd, env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let id = fork ? null : session, buf = '', err = '', result = null, cancelled = false, ended = false;
    const job = { cancel() { cancelled = true; child.kill('SIGINT'); setTimeout(() => child.kill('SIGKILL'), 5000).unref(); } };
    if (id) running.set(id, job);
    const line = l => {
      let e; try { e = JSON.parse(l); } catch { return; }
      if (e.type === 'system' && e.subtype === 'init' && e.session_id && !id) { id = e.session_id; running.set(id, job); onSession?.(id); }
      if (e.type === 'result') result = e;
    };
    child.stdout.setEncoding('utf8').on('data', d => { buf += d; const ls = buf.split('\n'); buf = ls.pop(); ls.forEach(line); });
    child.stderr.setEncoding('utf8').on('data', d => { err = (err + d).slice(-2000); });
    const end = (code, message) => {
      if (ended) return; ended = true;
      if (buf) line(buf);
      if (id) running.delete(id);
      const failed = code !== 0 || result?.is_error;
      const why = message || (typeof result?.result === 'string' && result.result) || result?.errors?.join('\n') || err.trim() || `claude exited (${code})`;
      // The pool changes accounts by design, so this check has nothing to protect here.
      if (failed && !cancelled && !accountSwitch && /This session was started with/i.test(why + err)) return void run({ session, fork, cwd, text, onSession, onEnd }, true);
      onEnd?.({ id, cancelled, error: failed && !cancelled ? why.slice(0, 600) : null });
    };
    child.on('error', e => end(-1, e.message));
    child.on('close', code => end(code));
    child.stdin.on('error', () => {});
    child.stdin.end(text);          // not an argument: other users could read it in the process list
  }

  return {
    run, busy: id => running.has(id),
    cancel(id) { const j = running.get(id); j?.cancel(); return !!j; },
    close() { for (const j of running.values()) j.cancel(); },
  };
}
