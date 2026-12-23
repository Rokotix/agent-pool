// Ends the server when it is asked to: by a signal, or by the desktop app that started it.

const LAST_MS = 300;      // for what was just asked to stop

/** @param close stops everything that runs */
export function onShutdown(close) {
  function shutdown() {
    close();
    setTimeout(() => process.exit(0), LAST_MS);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // Started by the desktop app: it asks over IPC (signals do not reach a child on Windows), and if the app
  // goes away without asking, the server goes with it.
  if (!process.send) return;
  process.on('message', m => { if (m?.type === 'shutdown') shutdown(); });
  process.on('disconnect', shutdown);
  if (!process.connected) shutdown();      // it went away before this
}
