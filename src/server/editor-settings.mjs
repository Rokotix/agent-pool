// The settings.json of one editor: what it says about Claude Code's variables, a copy before it is changed, and
// the write itself.

import { readFile, writeFile, mkdir, rename, stat, lstat, realpath, access, chmod, readdir, constants } from 'node:fs/promises';
import { join } from 'node:path';
import { userDir } from './editors.mjs';
import { scan, parseValue } from './jsonc.mjs';

export const KEY = 'claudeCode.environmentVariables';

export async function readSettings(ide) {
  const path = join(userDir(ide), 'settings.json');
  let text = '';
  try { text = await readFile(path, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  let entries = null, problem = null;    // entries: the list as the user wrote it, whatever is in it
  if (text.trim()) {
    const m = scan(text).members.findLast(x => x.key === KEY);
    if (m) {
      const v = parseValue(text.slice(m.valueStart, m.valueEnd));
      if (Array.isArray(v)) entries = v;
      else {
        problem = `${ide.name}: "${KEY}" in settings.json is not a list. `
          + 'Change it to a list ([ ]) or delete that setting, then try again.';
      }
    }
  }
  return { path, text, entries, problem };
}

const portOf = u => {
  try { return Number(new URL(u).port) || null; } catch { return null; }
};
const local = u => {
  try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(u).hostname); } catch { return false; }
};

export function describe(entries, port) {
  const get = n => String(entries?.find(e => e?.name === n)?.value ?? '');
  const base = get('ANTHROPIC_BASE_URL'), hp = get('HTTPS_PROXY') || get('https_proxy');
  if (base && local(base) && portOf(base) === port && !hp) return { state: 'connected', text: `Agent Pool · :${port}` };
  if (hp) return { state: 'other', text: local(hp) ? `Proxy :${portOf(hp)}${portOf(hp) === 3456 ? ' (main proxy)' : ''}` : `Proxy ${hp}` };
  if (base) return { state: 'other', text: `Base URL ${base}` };
  return { state: 'none', text: 'Direct (no proxy)' };
}

const refusal = (ide, why) => Object.assign(new Error(`${ide.name}: settings.json ${why}`), { plain: true });
const can = (path, how) => access(path, how).then(() => true, () => false);

/**
 * The file a change of this editor's settings goes to: the one a link points at, so that the link stays. Refuses a
 * link that points nowhere and a read-only file.
 */
export async function writeTarget(ide) {
  let path = join(userDir(ide), 'settings.json');
  const found = await lstat(path).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (!found) return path;
  if (found.isSymbolicLink()) {
    path = await realpath(path).catch(() => {
      throw refusal(ide, 'is a link that points to no file. Repair or remove the link, then try again.');
    });
  }
  // A file that cannot even be read is left to the reading, which says so.
  if (await can(path, constants.R_OK) && !await can(path, constants.W_OK)) {
    throw refusal(ide, 'is read-only. Make it writable, then try again.');
  }
  return path;
}

export async function atomicWrite(ide, text) {
  const path = await writeTarget(ide);
  let mode = 0o644, kept = false;
  try {
    mode = (await stat(path)).mode & 0o777;
    kept = true;
  } catch { /* no file yet, or the write below fails and says why */ }
  const tmp = `${path}.agent-pool-${process.pid}.tmp`;
  await writeFile(tmp, text, { mode });
  if (kept) await chmod(tmp, mode);          // the umask must not narrow the file's own mode
  await rename(tmp, path);
}

export async function backup(dataDir, ide, text) {
  if (!text) return null;
  const dir = join(dataDir, 'ide-backups');
  await mkdir(dir, { recursive: true });
  // A copy can hold proxy passwords. Older ones are closed too; one that cannot be changed stops nothing.
  const older = (await readdir(dir)).filter(n => n.endsWith('.settings.json'));
  await Promise.allSettled(older.map(n => chmod(join(dir, n), 0o600)));
  return writeNew(join(dir, `${ide.id}-${new Date().toISOString().replace(/[:.]/g, '-')}`), text);
}

// Never over an earlier copy: two can be made in one millisecond. "_" sorts after ".", so the names stay in order.
async function writeNew(stem, text) {
  for (let n = 0; ; n++) {
    const file = `${stem}${n ? `_${String(n).padStart(3, '0')}` : ''}.settings.json`;
    try {
      await writeFile(file, text, { mode: 0o600, flag: 'wx' });
      return file;
    } catch (e) {
      if (e.code !== 'EEXIST' || n === 999) throw e;
    }
  }
}
