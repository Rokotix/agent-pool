// Runs a message from Telegram as the next turn of a Claude Code chat that is not open anywhere:
// `claude -p --resume`, through the pool, in the same session. Two processes writing one session lose messages, so a chat that is open
// is closed first, when the user says so (open-chats.mjs). Permission mode is always "default": what the user's
// own rules do not allow is asked for in Telegram (approvals.mjs), or refused.

import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { CLOSING, isEnding } from './shutdown.mjs';

const WIN = process.platform === 'win32';
const POLL_MS = 250;

export function findClaude() {
  const home = homedir(), bin = WIN ? 'claude.exe' : 'claude';
  const dirs = [...(process.env.PATH || '').split(delimiter), join(home, '.local', 'bin'), join(home, '.claude', 'local'),
    ...(WIN ? [] : ['/opt/homebrew/bin', '/usr/local/bin'])];
  for (const d of dirs) if (d && existsSync(join(d, bin))) return join(d, bin);
  // The IDE extension brings its own.
  for (const e of ['.vscode', '.cursor', '.windsurf', '.vscode-insiders', '.vscode-oss', '.antigravity']) {
    const root = join(home, e, 'extensions');
    let names = [];
    try { names = readdirSync(root).filter(n => n.startsWith('anthropic.claude-code-')); } catch { continue; }
    for (const n of names.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))) {
      const f = join(root, n, 'resources', 'native-binary', bin);
      if (existsSync(f)) return f;
    }
  }
  return null;
}

// Not ours to pass on: this app may itself have been started from an agent's terminal.
const NOT_OURS = /^(ELECTRON_RUN_AS_NODE|CLAUDECODE|CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION_ID))$/;
function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (NOT_OURS.test(k)) delete env[k];
  return env;
}

function argsFor({ session, images, model, effort, mode }, settings, accountSwitch) {
  return ['-p', '--resume', session, '--output-format', 'stream-json', '--verbose', '--permission-mode', mode || 'default',
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--effort', effort] : []),
    ...(images.length ? ['--input-format', 'stream-json'] : []),
    ...(accountSwitch ? ['--allow-account-switch'] : []),
    '--settings', settings];
}

function inputFor(text, images) {
  if (!images.length) return text;
  const content = images.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.type, data: i.data } }));
  if (text) content.push({ type: 'text', text });
  return JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
}

const reasonOf = result => (typeof result?.result === 'string' && result.result) || result?.errors?.join('\n');

/** @param settings () => what --settings gets: the pool's address, and the hook when it is not installed. */
export function createRunner({ settings }) {
  const running = new Map();   // session id -> child

  function run({ session, cwd, text, images = [], model, effort, mode, onEnd }, accountSwitch = false) {
    if (isEnding()) throw new Error(CLOSING);
    const bin = findClaude();
    if (!bin) throw new Error('Claude Code is not installed on this computer.');
    if (!cwd || !existsSync(cwd)) throw new Error('The folder of that chat is gone.');
    const args = argsFor({ session, images, model, effort, mode }, settings(), accountSwitch);
    const child = spawn(bin, args, { cwd, env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let buf = '', err = '', result = null, cancelled = false, ended = false;
    running.set(session, {
      cancel() {
        cancelled = true;
        child.kill('SIGINT');
        setTimeout(() => child.kill('SIGKILL'), 5000).unref();
      },
    });
    const line = l => {
      let e;
      try { e = JSON.parse(l); } catch { return; }
      if (e.type === 'result') result = e;
    };
    child.stdout.setEncoding('utf8').on('data', d => {
      const lines = (buf + d).split('\n');
      buf = lines.pop();
      lines.forEach(line);
    });
    child.stderr.setEncoding('utf8').on('data', d => { err = (err + d).slice(-2000); });
    const end = (code, message) => {
      if (ended) return;
      ended = true;
      if (buf) line(buf);
      running.delete(session);
      const failed = (code !== 0 || result?.is_error) && !cancelled;
      const why = message || reasonOf(result) || err.trim() || `claude exited (${code})`;
      // The pool changes accounts by design, so this check has nothing to protect here.
      if (failed && !accountSwitch && /This session was started with/i.test(why + err)) {
        // Nobody above to catch it here: the folder may be gone by now.
        try {
          return run({ session, cwd, text, images, model, effort, mode, onEnd }, true);
        } catch (e) {
          return onEnd?.({ cancelled, error: e.message });
        }
      }
      onEnd?.({ cancelled, error: failed ? why.slice(0, 600) : null });
    };
    child.on('error', e => end(-1, e.message));
    child.on('close', code => end(code));
    child.stdin.on('error', () => {});
    // Not an argument: other users could read it in the process list.
    child.stdin.end(inputFor(text, images));
  }

  return {
    run, busy: id => running.has(id),
    /** Waits until nothing runs in this chat, `ms` at most. Resolves with whether that is so. */
    async ends(id, ms) {
      for (let left = ms; left > 0 && running.has(id); left -= POLL_MS) await new Promise(ok => { setTimeout(ok, POLL_MS); });
      return !running.has(id);
    },
    cancel(id) {
      const job = running.get(id);
      job?.cancel();
      return !!job;
    },
    close() { for (const j of running.values()) j.cancel(); },
  };
}
