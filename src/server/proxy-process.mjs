// The proxy started by this app: the engine's `server` command as a child process.

import { spawnEngine } from './engine.mjs';
import { DEMO, RESERVED_PORTS } from './environment.mjs';
import { emit } from './live-output.mjs';
import { configuredPort } from './pool-config.mjs';
import { portOpen } from './proxy-status.mjs';
import { CLOSING, isEnding } from './shutdown.mjs';

// It waits up to 10 s for a sign-in under way, saves, and gives open requests 2 s, or proxy.drainTimeoutSeconds when that is set.
const STOP_MS = 15_000;

/** @param onChange called when it has started and when it has stopped */
export function createProxyProcess({ onChange }) {
  const proxy = { child: null, out: '', listeners: new Set(), running: false, code: null, startedAt: null };

  /** Null when it was started, or why not. */
  async function start() {
    if (DEMO) return 'Demo mode: the fake accounts have no tokens, so the proxy cannot start.';
    if (proxy.child) return 'The proxy is already running.';
    const port = await configuredPort();
    if (!port) return 'Could not read proxy.port from the config.';
    if (RESERVED_PORTS.has(port)) return `Port ${port} belongs to the main proxy on this machine (:3456); change proxy.port.`;
    if (await portOpen(port)) return `Something else is listening on port ${port}. Not starting, to avoid a clash.`;
    if (isEnding()) return CLOSING;
    proxy.out = '';
    proxy.code = null;
    const child = spawnEngine(['server', '--headless'], 'ignore');
    proxy.child = child;
    proxy.running = true;
    proxy.startedAt = Date.now();
    onChange();
    child.stdout.on('data', d => emit(proxy, d.toString()));
    child.stderr.on('data', d => emit(proxy, d.toString()));
    child.on('error', e => emit(proxy, `\n[ui] ${e.message}\n`));
    child.on('close', code => {
      emit(proxy, `\n[ui] proxy stopped (exit ${code}).\n`);
      Object.assign(proxy, { child: null, running: false, code });
      onChange();
    });
    return null;
  }

  /** Null when it was asked to stop, or why not. A second signal ends it at once, so this sends only one. */
  function stop() {
    const c = proxy.child;
    if (!c || c.killed) return c ? 'The proxy is already stopping.' : 'The proxy is not running.';
    c.kill('SIGTERM');
    setTimeout(() => { if (proxy.child === c) c.kill('SIGKILL'); }, STOP_MS);
    return null;
  }

  return {
    start, stop,
    output: proxy,                      // for live-output.mjs
    get running() { return proxy.running; },
    get pid() { return proxy.child?.pid ?? null; },
    get startedAt() { return proxy.startedAt; },
    /** For the end of the app, which does not wait: the engine saves and ends by itself. */
    close() { stop(); },
  };
}
