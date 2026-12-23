// Starts the server step by step, and ends it when it is asked to: by a signal, or by the desktop app that started it.
// Once the end has begun nothing is started any more: whatever starts a process asks isEnding() first.

const LAST_MS = 300;        // for what was just asked to stop
const MAX_MS = 5000;        // for a step of the start that does not end

export const CLOSING = 'Agent Pool is closing.';
let ending = false;
export const isEnding = () => ending;

let start = Promise.resolve();

/** Runs the steps of the start one after another. None begins once the end has. */
export function startUp(steps) {
  const run = async () => {
    for (const step of steps) {
      if (ending) return;
      await step();
    }
  };
  start = run();
  return start;
}

/** @param close stops everything that runs */
export function onShutdown(close) {
  async function shutdown() {
    if (ending) return;       // asked twice: a signal, and the app that goes away
    ending = true;
    setTimeout(() => process.exit(0), MAX_MS);
    try {
      close();
      // The step of the start that is under way may be writing a file.
      await Promise.all([start, new Promise(r => { setTimeout(r, LAST_MS); })]);
    } catch (e) {
      console.error(`Closing: ${e.message}`);
    }
    process.exit(0);
  }
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // Started by the desktop app: it asks over IPC (signals do not reach a child on Windows), and if the app
  // goes away without asking, the server goes with it. Nobody reads what is printed then.
  if (!process.send) return;
  for (const out of [process.stdout, process.stderr]) out.on('error', () => {});
  process.on('message', m => { if (m?.type === 'shutdown') shutdown(); });
  process.on('disconnect', shutdown);
  if (!process.connected) shutdown();      // it went away before this
}

/** Tells the desktop app, unless it went away: without the callback Node ends this process for that. */
export function tellApp(message) {
  if (process.connected) process.send(message, () => {});
}
