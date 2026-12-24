// An editor was connected, or taken off the pool: has its open windows loaded again, by our extension there, so that nobody
// has to do it. Each once its chats rest and nobody is at work in it. New chats need none of this.

import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRunning } from './editors.mjs';

const LOOK_MS = 3000, VALID_MS = 15_000;
const ANSWERS_MS = 30_000;       // by then every window that has the extension has said that it is there, also on a busy computer
const LIMIT_MS = 3_600_000;

/** @param helper createEditorHelper() @param rest createWindowRest() */
export function createWindowSwitch({ helper, rest, times = { look: LOOK_MS, answers: ANSWERS_MS, limit: LIMIT_MS } }) {
  const jobs = new Map();        // id of an editor -> { state: 'waiting' or 'manual', windows: those the user has to load again }
  const cleared = rm(helper.asks, { recursive: true, force: true }).catch(() => {});      // nothing of an earlier run is acted on
  let stopped = false;
  const pause = ms => new Promise(done => { setTimeout(done, ms).unref(); });

  async function ask(dir, about) {
    await writeFile(join(dir, 'ask.tmp'), JSON.stringify({ ...about, until: Date.now() + VALID_MS }), { mode: 0o600 });
    await rename(join(dir, 'ask.tmp'), join(dir, 'ask.json'));
  }
  /** The windows that said they are there and still are. */
  async function present(dir, all) {
    const names = await readdir(dir).catch(() => []);
    return names.map(name => Number(name.match(/^(\d+)\.json$/)?.[1])).filter(pid => all.has(pid));
  }
  async function restOf(pid, all) {
    return await rest.unknown(pid, all) ? { unknown: true } : rest.of(pid, all);
  }
  /** Until no window is left that began before. @returns the windows that are still as they were */
  async function goOn(ide, dir, about, before, current) {
    const end = Date.now() + times.limit;
    let soonest = Infinity, left = before;
    for (let held = null; current() && Date.now() < end; await pause(times.look)) {
      const all = await rest.processes();
      if (!all) continue;                                                 // the computer is too busy to tell
      const there = await present(dir, all);
      left = new Set([...before, ...there].filter(pid => all.has(pid)));
      if (!isRunning(ide, all) || !there.length && Date.now() > soonest) return left;
      const windows = Object.fromEntries(await Promise.all(there.map(async pid => [pid, await restOf(pid, all)])));
      if (!current()) break;
      await ask(dir, { ...about, windows });
      if (held === null) held = await helper.hold(ide);                   // the question is there when the extension starts
      if (!held) return left;
      if (soonest === Infinity) soonest = Date.now() + times.answers;
    }
    return left;
  }
  async function run(ide, job) {
    const all = await rest.processes(), dir = join(helper.asks, ide.id), current = () => !stopped && jobs.get(ide.id) === job;
    if (!isRunning(ide, all)) return new Set();
    const before = await rest.windows(ide.program, all);
    if (!helper.possible || !ide.cli) return before;
    await cleared;
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true, mode: 0o700 });
    try {
      return await goOn(ide, dir, { root: ide.root, at: job.at }, before, current);
    } finally {
      if (current()) {
        await rm(dir, { recursive: true, force: true });
        helper.release(ide);                                              // not waited for: it runs the editor's own program
      }
    }
  }
  return {
    /** Never rejects. Asked again for an editor, it begins anew. */
    async start(ide) {
      const job = { state: 'waiting', at: Date.now(), windows: new Set() };
      jobs.set(ide.id, job);
      try {
        job.windows = await run(ide, job);
      } catch (e) {
        console.error(`${ide.name}: its open windows could not be loaded again. ${e.message}`);
      }
      if (jobs.get(ide.id) !== job) return;
      if (job.windows.size) job.state = 'manual';
      else jobs.delete(ide.id);
    },
    /** 'waiting' until its windows can be loaded again, 'manual' when the user has to do it, or null. */
    state(id) {
      const job = jobs.get(id);
      if (job?.state !== 'manual') return job?.state ?? null;
      return [...job.windows].some(isAlive) ? 'manual' : null;
    },
    /** The app ends: no window is loaded again without it. */
    stop() {
      stopped = true;
      return rm(helper.asks, { recursive: true, force: true }).catch(() => {});
    },
  };
}
function isAlive(pid) {
  try {
    return process.kill(pid, 0);
  } catch (e) { return e.code === 'EPERM'; }
}
