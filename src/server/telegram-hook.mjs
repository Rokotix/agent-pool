// What the Telegram options need on this computer: the hook's listener, the hooks in Claude Code's settings, and
// the program that Claude Code is started through in an editor.

import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hookEntry, setHooks } from './claude-hooks.mjs';
import { canHaveProgram, installProgram, makeProgram, PROGRAM } from './editor-program.mjs';
import { DATA_DIR, DEMO } from './environment.mjs';
import { hookServer } from './hook-server.mjs';
import { openEntry } from './open-chats.mjs';

const HOOK_STATE = join(DATA_DIR, 'telegram-hook.json');
const WRAPPER = join(DATA_DIR, PROGRAM);
const WIN = process.platform === 'win32';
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
  let wrapTaken = [];            // editors with a process wrapper of the user's own
  // Whether the program for editors runs here. On Windows only a trial run of it tells, so until one has
  // succeeded the answer is no: the page and the bot then say that an open chat has to be closed first.
  let reaches = !WIN;
  let problem = null;            // why the program is not there or does not run, in words for the user
  let queue = Promise.resolve();
  let failed = null, retry = null;      // failed: why the settings could not be changed
  let notSet = null, setAgain = null;   // notSet: which editors could not be set up, and why

  /** Without the program Claude Code would not start from an editor: then the editors are left as they were. */
  async function putInPlace() {
    try {
      await installProgram({ dir: DATA_DIR, sock: deliver.sock });
      problem = null;
      return true;
    } catch (e) {
      if (!WIN) throw e;
      // Antivirus takes the launcher away now and then. Saying so beats a chat that silently cannot be written to.
      console.error(`Telegram: ${e.message}`);
      problem = `Messages cannot go into a chat that is open in an editor: ${e.message} `
        + 'Open Agent Pool again to put the program back and try it once more.';
      return false;
    }
  }

  async function wrapEditors() {
    if (DEMO) return;
    const on = telegram.options.control;
    if (on) reaches = await putInPlace();
    else problem = null;           // nothing is in anybody's way while the option is off
    await setEditors();
    if (!on) await makeProgram().catch(() => {});       // ahead of its use; tried again then, and said if it fails
  }

  /** Points the editors at the program. One that cannot be changed is tried again, which leaves the program as it is. */
  async function setEditors() {
    clearTimeout(setAgain);
    const on = telegram.options.control, failures = [];
    wrapTaken = await ide.wrap(on && reaches ? WRAPPER : null, WRAPPER, why => failures.push(why));
    notSet = on && failures.length ? `${failures.join(' ')} Agent Pool tries again every minute.` : null;
    if (notSet) tryAgain();
    helper.settle(on && reaches);          // not waited for: it runs the editor's own program, which takes seconds
  }
  function tryAgain() {
    setAgain = setTimeout(() => inTurn(setEditors).catch(tryAgain), RETRY_MS).unref();
  }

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
    await wrapEditors();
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
  /** Makes the hook's listener and Claude Code's settings match the options. */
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
    sync, wrapEditors: () => inTurn(wrapEditors),
    /** Whether a message gets into a chat that is open in a connected editor. */
    reachesEditors: () => reaches && !failed && !notSet,
    /** Why prompts and messages do not work at all. It is tried again by itself. */
    setupProblem: () => failed,
    /** Why it does not: the program for editors would not run, or an editor could not be set up. Null while nothing is wrong. */
    editorProblem: () => problem || notSet,
    /**
     * Whether turning the option on will write claudeCode.claudeProcessWrapper into the editors' settings. That is
     * what has to be disclosed before the user agrees, so it asks whether the program is here or can be made, not
     * whether a trial run has proved it: both only happen afterwards.
     */
    setsEditors: () => !DEMO && canHaveProgram(),
    wrapTaken: () => wrapTaken,
    close() {
      clearTimeout(retry);
      clearTimeout(setAgain);
      hook?.close();
    },
  };
}
