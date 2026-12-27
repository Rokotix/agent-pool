// What the Telegram options need on this computer: the hook's listener, the hooks in Claude Code's settings, the door for
// chats that are open in an editor, and the program they are started through there (telegram-editors.mjs).

import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hookEntry, setHooks } from './claude-hooks.mjs';
import { DATA_DIR, DEMO } from './environment.mjs';
import { hookServer } from './hook-server.mjs';
import { openEntry } from './open-chats.mjs';
import { createTelegramEditors } from './telegram-editors.mjs';

const HOOK_STATE = join(DATA_DIR, 'telegram-hook.json');
const RETRY_MS = Number(process.env.AP_HOOK_RETRY_MS) || 60_000;

async function readState() {
  try { return JSON.parse(await readFile(HOOK_STATE, 'utf8')); } catch { return null; }   // never on
}
const saveState = state => writeFile(HOOK_STATE, JSON.stringify(state), { mode: 0o600 });

/** Makes Claude Code's settings match: the hooks in when `on`, those of open chats only with `control`. */
async function writeHooks(hook, state, { on, control }) {
  const next = { port: hook.port, secret: hook.secret, installed: on };
  // Noted before the settings are changed, so a crash in between still gets cleaned up.
  // `copied` stays false until they are really in: a try that failed must not cost the next one its copy.
  await saveState({ ...next, installed: on || !!state?.installed, copied: false });
  const report = control ? await openEntry({ dir: DATA_DIR, port: hook.port, secret: hook.secret }) : null;
  await setHooks({
    PermissionRequest: on ? hookEntry(hook.port, hook.secret) : null, SessionStart: report, Stop: report,
  }, state?.installed && state.copied !== false ? null : join(DATA_DIR, 'claude-backups'));
  await saveState(next);
}

export function createTelegramHook({ telegram, ide, deliver, helper, onAsk }) {
  let hook = null;               // { port, secret, close }
  let queue = Promise.resolve();
  let failed = null, retry = null;      // failed: why the settings could not be changed
  const editors = createTelegramEditors({ telegram, ide, deliver, helper, inTurn, retryMs: RETRY_MS });

  async function match() {
    if (DEMO) return;
    const { prompts, control } = telegram.options, on = prompts || control;
    const state = await readState();
    if (on && !hook) {
      const secret = state?.secret || randomBytes(24).toString('base64url');
      hook = { secret, ...(await hookServer({ port: state?.port, secret, onAsk, onOpen: deliver.openChats.report })) };
    }
    if (hook) await writeHooks(hook, state, { on, control });
    else if (state?.installed) {
      await setHooks({ PermissionRequest: null, SessionStart: null, Stop: null });
      await saveState({ ...state, installed: false });
    }
    if (control) await deliver.routes.listen();
    await editors.wrap();
    if (!control) deliver.routes.close();
    if (hook && !on) {
      telegram.prompts.closeAll();
      hook.close();
      hook = null;
    }
  }

  /** One at a time. */
  function inTurn(work) {
    const run = queue.then(work);
    queue = run.catch(() => {});
    return run;
  }
  /** Makes the hook's listener, Claude Code's settings and the editors match the options. */
  async function sync() {
    clearTimeout(retry);
    try {
      await inTurn(match);
      failed = null;
      telegram.ready?.();
    } catch (e) {
      failed = e.message;
      retry = setTimeout(() => sync().catch(() => {}), RETRY_MS).unref();
      throw e;
    }
  }

  return {
    sync, wrapEditors: () => inTurn(editors.wrap),
    /** Whether a message gets into a chat that is open in a connected editor. */
    reachesEditors: () => editors.reaches() && !failed,
    /** Why prompts and messages do not work at all. It is tried again by itself. */
    setupProblem: () => failed,
    editorProblem: editors.problem,
    setsEditors: editors.sets,
    wrapTaken: editors.wrapTaken,
    close() {
      clearTimeout(retry);
      editors.close();
      hook?.close();
    },
  };
}
