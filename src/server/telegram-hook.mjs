// What the Telegram options need on this computer: the hook's listener, the hooks in Claude Code's settings, and
// the program that Claude Code is started through in an editor.

import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { hookEntry, hookServer, setHooks } from './approvals.mjs';
import { ROUTE_SOCK } from './deliver.mjs';
import { DATA_DIR, DEMO } from './environment.mjs';
import { openEntry } from './open-chats.mjs';
import { CAN_ROUTE, installWrapper } from './routes.mjs';

const HOOK_STATE = join(DATA_DIR, 'telegram-hook.json');
const WRAPPER = join(DATA_DIR, 'claude-in-editor.sh');

async function readState() {
  try { return JSON.parse(await readFile(HOOK_STATE, 'utf8')); } catch { return null; }   // never on
}
const saveState = state => writeFile(HOOK_STATE, JSON.stringify(state), { mode: 0o600 });

/** Makes Claude Code's settings match: the hooks in when `on`, those of open chats only with `control`. */
async function writeHooks(hook, state, { on, control }) {
  const next = { port: hook.port, secret: hook.secret, installed: on };
  // Noted before the settings are changed, so a crash in between still gets cleaned up.
  await saveState({ ...next, installed: on || !!state?.installed });
  const report = control ? await openEntry({ dir: DATA_DIR, port: hook.port, secret: hook.secret }) : null;
  await setHooks({
    PermissionRequest: on ? hookEntry(hook.port, hook.secret) : null, SessionStart: report, Stop: report,
  }, state?.installed ? null : join(DATA_DIR, 'claude-backups'));
  await saveState(next);
}

export function createTelegramHook({ telegram, ide, deliver, onAsk }) {
  let hook = null;               // { port, secret, close }
  let wrapTaken = [];            // editors with a process wrapper of the user's own
  let queue = Promise.resolve();

  async function wrapEditors() {
    if (DEMO || !CAN_ROUTE) return;
    const on = telegram.options.control;
    if (on) await installWrapper({ dir: DATA_DIR, sock: ROUTE_SOCK });
    wrapTaken = await ide.wrap(on ? WRAPPER : null, WRAPPER);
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

  return {
    /** Makes the hook's listener and Claude Code's settings match the options. One at a time. */
    sync() {
      const run = queue.then(match);
      queue = run.catch(() => {});
      return run;
    },
    wrapEditors,
    wrapTaken: () => wrapTaken,
    close() { hook?.close(); },
  };
}
