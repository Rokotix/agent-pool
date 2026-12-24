// Connect an IDE's Claude Code extension to Agent Pool.
//
// The extension reads `claudeCode.environmentVariables` from the IDE's user settings.json
// and launches Claude Code with those variables. Connecting sets ANTHROPIC_BASE_URL to
// this pool's proxy (base-URL mode: no CA needed, Claude Code keeps its own login, which
// the proxy accepts from loopback, or gets a placeholder: editor-sign-in.mjs) and drops the
// proxy variables another setup may have left there (e.g. HTTPS_PROXY to the main proxy on
// :3456). Those previous values are saved in data/ide-state.json and put back by disconnect.
//
// settings.json is JSONC: it is edited in place, member by member (jsonc.mjs), so the user's
// comments and formatting survive. A full copy of the file is kept in data/ide-backups/ first.

import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { EXTENSION_ID, findExtension, installExtension } from './editor-extension.mjs';
import { settleSignIn, signedIn, signInNote, signInState, withoutPlaceholder } from './editor-sign-in.mjs';
import { IDES, SUPPORTED, findCli, runningApps, userDir } from './editors.mjs';
import { KEY, atomicWrite, backup, describe, readSettings, writeTarget } from './editor-settings.mjs';
import { wrapFailure, wrapOne } from './editor-wrapper.mjs';
import { parseValue, scan, setMember } from './jsonc.mjs';

export { EXTENSION_ID, SUPPORTED };
// Variables that decide where Claude Code sends its traffic. Connect replaces them, disconnect restores them.
const MANAGED = new Set(['ANTHROPIC_BASE_URL', 'HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy',
  'NO_PROXY', 'no_proxy', 'NODE_EXTRA_CA_CERTS']);

export function createIde({ dataDir, port: getPort }) {
  const stateFile = join(dataDir, 'ide-state.json');
  const loadState = async () => {
    try { return JSON.parse(await readFile(stateFile, 'utf8')) || {}; } catch { return {}; }
  };
  // It can hold proxy passwords: closed to others before anything is written into it.
  const saveState = async s => {
    await chmod(stateFile, 0o600).catch(e => { if (e.code !== 'ENOENT') throw e; });
    await writeFile(stateFile, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
  };
  const byId = id => {
    const ide = IDES.find(i => i.id === id);
    if (!ide) throw new Error(`Unknown IDE: ${id}`);
    return ide;
  };

  async function list() {
    const port = await getPort();
    const [ps, saved] = await Promise.all([runningApps(), loadState()]);
    const out = [];
    for (const ide of IDES) {
      const { cli, app } = findCli(ide);
      const hasDir = existsSync(userDir(ide));
      if (!cli && !hasDir) continue;
      let cur, error = null;
      try { cur = await readSettings(ide); } catch (e) { error = `settings.json could not be read: ${e.message}`; }
      if (cur?.problem) error = cur.problem;
      const extension = await findExtension(ide.ext);
      const d = cur && !cur.problem ? describe(cur.entries, port) : { state: 'none', text: '—' };
      out.push({
        id: ide.id, name: ide.name, cli: !!cli,
        running: !!app && ps.includes(app + '/'),
        extension: extension?.version ?? null,
        signIn: d.state === 'connected' ? await signInState(extension, cur.entries) : null,
        settingsPath: join(userDir(ide), 'settings.json'),
        state: d.state, current: d.text, restorable: !!saved[ide.id], error,
      });
    }
    return { port, ides: out, supported: SUPPORTED };
  }

  /** @returns what findExtension() gives, or null when it is not installed and could not be */
  async function ensureExtension(ide, log) {
    const installed = await findExtension(ide.ext);
    if (installed) {
      log.push(`Claude Code extension already installed (${installed.version}).`);
      return installed;
    }
    const { cli } = findCli(ide);
    if (!cli) {
      log.push(`Claude Code extension is not installed and the ${ide.name} command line was not found: `
        + `install "${EXTENSION_ID}" from the Extensions panel.`);
      return null;
    }
    log.push(`$ ${ide.bin} --install-extension ${EXTENSION_ID}`);
    const r = await installExtension(cli);
    if (r.out) log.push(r.out);
    if (!r.ok) {
      log.push('Could not install the extension automatically: '
        + `install "${EXTENSION_ID}" from the ${ide.name} Extensions panel.`);
    }
    return findExtension(ide.ext);
  }

  async function connect(id) {
    const ide = byId(id), port = await getPort();
    if (!port) throw new Error('No proxy port in the config.');
    const log = [];
    await writeTarget(ide);                   // refused before anything is installed or written
    const early = await readSettings(ide);              // settings that are refused: nothing is done at all
    if (early.problem) throw new Error(early.problem);
    const extension = await ensureExtension(ide, log);
    // Asked before the file is read to be changed: an answer can take a while.
    const known = await signedIn(extension, (await readSettings(ide)).entries || []);

    const cur = await readSettings(ide);
    if (cur.problem) throw new Error(cur.problem);
    const state = await loadState();
    // Keep the first snapshot: reconnecting must not overwrite the values from before Agent Pool.
    if (!state[ide.id]) {
      const previous = cur.entries ? cur.entries.filter(e => MANAGED.has(e?.name)) : null;
      state[ide.id] = { previous, keyExisted: !!cur.entries, at: new Date().toISOString() };
    }
    const keep = (cur.entries || []).filter(e => !MANAGED.has(e?.name));
    const next = settleSignIn(known, [...keep, { name: 'ANTHROPIC_BASE_URL', value: `http://localhost:${port}` }]);
    const text = setMember(cur.text, next, KEY);
    parseValue(text);                                            // never write something that no longer parses
    const bak = await backup(dataDir, ide, cur.text);
    await mkdir(userDir(ide), { recursive: true });
    await atomicWrite(ide, text);
    await saveState(state);
    log.push(`Wrote ${KEY} in ${cur.path}: ANTHROPIC_BASE_URL=http://localhost:${port}`);
    const note = signInNote(cur.entries || [], next);
    if (note) log.push(note);
    if (bak) log.push(`Backup of the previous file: ${bak}`);
    return { ok: true, log };
  }

  async function disconnect(id) {
    const ide = byId(id);
    const cur = await readSettings(ide);
    if (cur.problem) throw new Error(cur.problem);
    const state = await loadState();
    const snap = state[ide.id];
    // Without a record, an editor that points at this pool is still taken off it; any other is left as it is.
    if (!snap && describe(cur.entries, await getPort()).state !== 'connected') {
      return { ok: true, log: [`${ide.name} was not connected by Agent Pool: nothing was changed.`] };
    }
    await writeTarget(ide);
    const ours = e => (snap ? MANAGED.has(e?.name) : e?.name === 'ANTHROPIC_BASE_URL');
    const keep = withoutPlaceholder(cur.entries || []).filter(e => !ours(e));
    const restored = [...keep, ...(snap?.previous || [])];
    const next = restored.length || snap?.keyExisted ? restored : null;
    const text = setMember(cur.text, next, KEY);
    parseValue(text);
    const bak = await backup(dataDir, ide, cur.text);
    await atomicWrite(ide, text);
    delete state[ide.id];
    await saveState(state);
    const log = [snap?.previous?.length
      ? `Restored the previous settings in ${cur.path}: ${snap.previous.map(e => e.name).join(', ')}`
      : `Removed Agent Pool from ${cur.path}.`];
    if (bak) log.push(`Backup of the file before this change: ${bak}`);
    return { ok: true, log };
  }

  /**
   * Has the extension of the connected IDEs start Claude Code through `program` (null: as before). One that the
   * user set themselves is left alone. Returns the names of the IDEs where that is so. An editor that cannot be
   * changed stops neither the others nor the caller: `onFailure` gets why, and it is in the server's log.
   */
  async function wrap(program, ours, onFailure = () => {}) {
    const port = await getPort(), state = await loadState(), taken = [];
    for (const ide of IDES) {
      try {
        if (await wrapOne({ ide, dataDir, port, program, ours, connected: !!state[ide.id] })) taken.push(ide.name);
      } catch (e) {
        const why = wrapFailure(ide, e);
        console.error(why);
        onFailure(why);
      }
    }
    return taken;
  }

  return { list, connect, disconnect, wrap };
}

// exported for tests
export const _jsonc = { scan, setMember: (t, entries, key = KEY) => setMember(t, entries, key), parseValue, describe };
