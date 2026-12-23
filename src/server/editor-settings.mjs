// The settings.json of one editor: what it says about Claude Code's variables, a copy before it is changed, and
// the write itself.

import { readFile, writeFile, mkdir, rename, stat } from 'node:fs/promises';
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
      else problem = `"${KEY}" in ${path} is not a list. Change it to a list ([ ]) or delete that setting, then try again.`;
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

export async function atomicWrite(path, text) {
  let mode = 0o644;
  try { mode = (await stat(path)).mode & 0o777; } catch { /* no file yet, or the write below fails and says why */ }
  const tmp = `${path}.agent-pool-${process.pid}.tmp`;
  await writeFile(tmp, text, { mode });
  await rename(tmp, path);
}

export async function backup(dataDir, ide, text) {
  if (!text) return null;
  const dir = join(dataDir, 'ide-backups');
  await mkdir(dir, { recursive: true });
  const f = join(dir, `${ide.id}-${new Date().toISOString().replace(/[:.]/g, '-')}.settings.json`);
  await writeFile(f, text);
  return f;
}
