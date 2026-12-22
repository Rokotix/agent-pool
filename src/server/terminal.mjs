// A real terminal in the page: a login shell in a PTY (node-pty), streamed over a WebSocket (ws)
// to xterm.js. One shared session per UI server, so reloading the page reattaches to the same
// shell and replays its recent output. Optional: when node_modules is missing the UI still runs
// and the terminal tab explains how to enable it (npm install).

import { chmod, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, platform, arch } from 'node:os';
import { join } from 'node:path';

const REPLAY_BYTES = 256 * 1024;

export async function createTerminal({ root, allowRequest }) {
  let pty, WebSocketServer;
  try {
    pty = await import('node-pty');
    ({ WebSocketServer } = await import('ws'));
  } catch {
    return { available: false, reason: 'Run "npm install" in the agent-pool folder to enable the terminal.', handleUpgrade: (req, socket) => socket.destroy(), restart() {}, close() {} };
  }
  // npm 11 skips node-pty's install script, which is what marks its helper executable.
  // Without that bit every spawn fails with "posix_spawnp failed".
  const helper = join(root, 'node_modules', 'node-pty', 'prebuilds', `${platform()}-${arch()}`, 'spawn-helper');
  if (existsSync(helper)) {
    try { const m = (await stat(helper)).mode; if (!(m & 0o111)) await chmod(helper, m | 0o755); } catch {}
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  const clients = new Set();
  let proc = null, buf = '', size = { cols: 100, rows: 30 };

  function shellEnv() {
    const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'AgentPool' };
    // Settings that belong to this UI server, not to the user's shell.
    // ELECTRON_RUN_AS_NODE comes from the desktop app and would break Electron apps started from the shell.
    for (const k of ['UI_PORT', 'TC_PORT', 'DEMO', 'AP_DATA_DIR', 'AP_DESKTOP', 'ELECTRON_RUN_AS_NODE']) delete env[k];
    return env;
  }

  function broadcast(data) {
    for (const ws of clients) if (ws.readyState === 1) ws.send(data);
  }

  function spawnShell() {
    const shell = process.env.SHELL || (platform() === 'win32' ? 'powershell.exe' : '/bin/zsh');
    proc = pty.spawn(shell, platform() === 'win32' ? [] : ['-l'], {
      name: 'xterm-256color', cols: size.cols, rows: size.rows, cwd: homedir(), env: shellEnv(),
    });
    const me = proc;
    proc.onData(d => {
      buf += d;
      if (buf.length > REPLAY_BYTES) buf = buf.slice(buf.length - REPLAY_BYTES);
      broadcast(d);
    });
    proc.onExit(({ exitCode }) => {
      if (proc !== me) return;
      proc = null;
      const msg = `\r\n\x1b[2m[shell exited${exitCode ? ` with code ${exitCode}` : ''}. Press Enter to start a new one.]\x1b[0m\r\n`;
      buf += msg; broadcast(msg);
    });
  }

  function onMessage(raw) {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'i' && typeof m.d === 'string') {
      if (!proc) { if (/\r/.test(m.d)) { buf = ''; broadcast('\x1bc'); spawnShell(); } return; }
      proc.write(m.d);
    } else if (m.t === 'r') {
      const cols = Math.max(20, Math.min(500, m.c | 0)), rows = Math.max(5, Math.min(200, m.r | 0));
      size = { cols, rows };
      if (proc) try { proc.resize(cols, rows); } catch {}
    }
  }

  return {
    available: true,
    handleUpgrade(req, socket, head) {
      if (!allowRequest(req)) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); return socket.destroy(); }
      wss.handleUpgrade(req, socket, head, ws => {
        clients.add(ws);
        if (!proc) spawnShell();
        if (buf) ws.send(buf);
        ws.on('message', d => onMessage(String(d)));
        ws.on('close', () => clients.delete(ws));
      });
    },
    restart() {
      if (proc) { const p = proc; proc = null; try { p.kill(); } catch {} }
      buf = ''; broadcast('\x1bc');
      if (clients.size) spawnShell();
    },
    close() { if (proc) try { proc.kill(); } catch {} for (const ws of clients) ws.terminate(); },
  };
}
