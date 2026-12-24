// Puts our small extension (src/editor-helper) into the editors that start Claude Code through our program, and takes it
// out again. An editor that runs has it at once, without loading its window again.

import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runEditor } from './editor-extension.mjs';
import { wrapperOf } from './editor-wrapper.mjs';
import { IDES, findCli } from './editors.mjs';
import { isEnding } from './shutdown.mjs';
import { vsix } from './vsix.mjs';

const SOURCE = join(dirname(fileURLToPath(import.meta.url)), '..', 'editor-helper');
const ID = 'agent-pool.reopen-chats';
/** It finds the window of a chat by the process that started it, which is not looked up on Windows. */
export const HAS_HELPER = process.platform !== 'win32';

/** The version an editor has, or null. Its folder stays for a while after it was taken out, so the list is read. */
async function versionIn(ide) {
  try {
    const all = JSON.parse(await readFile(join(homedir(), ide.ext, 'extensions.json'), 'utf8'));
    return all.find(e => e.identifier?.id?.toLowerCase() === ID)?.version ?? null;
  } catch { return null; }      // no extensions at all
}

/** @param program the one that starts Claude Code in an editor */
export function createEditorHelper({ dataDir, program }) {
  const file = join(dataDir, 'reopen-chats.vsix'), note = join(dataDir, 'reopen-chats.json');
  let there = null, wanted = null, running = null;

  async function pack() {
    const [about, code] = await Promise.all(['package.json', 'extension.js'].map(name => readFile(join(SOURCE, name), 'utf8')));
    await writeFile(file, vsix(about, code), { mode: 0o600 });
    return JSON.parse(about).version;
  }
  // Editors belong to the user, not to one data folder: only what was put in from here is taken out from here.
  async function ours() {
    try { return new Set(JSON.parse(await readFile(note, 'utf8'))); } catch { return new Set(); }
  }
  async function mark(ide, on) {
    const ids = await ours();
    if (ids.has(ide.id) === on) return;
    if (on) ids.add(ide.id);
    else ids.delete(ide.id);
    await writeFile(note, JSON.stringify([...ids]), { mode: 0o600 });
  }
  async function run(ide, what, args) {
    const { cli } = findCli(ide);
    if (!cli || isEnding()) return false;
    const { ok, out } = await runEditor(cli, args);
    if (!ok) console.error(`${ide.name}: the extension that opens chats again could not be ${what}. ${out}`);
    return ok;
  }
  /** Resolves with whether the editor has it, for chats that start through our program. */
  async function settleOne(ide, on, version) {
    const has = await versionIn(ide), starts = await wrapperOf(ide);
    if (on && starts === undefined) return !!has;            // a slip in its settings, soon put right
    if (on && starts === program) {
      const good = has === version || await run(ide, 'installed', ['--install-extension', file, '--force']);
      if (good) await mark(ide, true);
      return good;
    }
    if (!(await ours()).has(ide.id)) return false;
    const another = starts !== program && /claude-in-editor\.(sh|exe)$/.test(starts ?? '');        // another copy of the app needs it now
    if (!has || another || await run(ide, 'removed', ['--uninstall-extension', ID])) await mark(ide, false);
    return false;
  }
  async function settleAll(on) {
    const version = on ? await pack() : null;
    let any = false;
    for (const ide of IDES) any = await settleOne(ide, on, version) || any;
    return any;
  }
  async function work() {
    while (wanted) {
      const { on } = wanted;
      wanted = null;
      try {
        there = await settleAll(on);
      } catch (e) {
        there = false;
        console.error(`The extension for editors: ${e.message}`);
      }
    }
    running = null;
  }
  return {
    possible: HAS_HELPER,
    /** One at a time, the last wish counts, and never rejects: without it the user opens the chat again. */
    settle(on) {
      if (!HAS_HELPER) return Promise.resolve();
      wanted = { on };
      running ??= work();
      return running;
    },
    /** Whether any editor has it. Null until that is known. */
    ready: () => there,
  };
}
