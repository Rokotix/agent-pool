// Connect an IDE's Claude Code extension to Agent Pool.
//
// The extension reads `claudeCode.environmentVariables` from the IDE's user settings.json
// and launches Claude Code with those variables. Connecting sets ANTHROPIC_BASE_URL to
// this pool's proxy (base-URL mode: no CA needed, Claude Code keeps its own login, which
// the proxy accepts from loopback) and drops the proxy variables another setup may have
// left there (e.g. HTTPS_PROXY to the main proxy on :3456). Those previous values are
// saved in data/ide-state.json and put back by disconnect.
//
// settings.json is JSONC: it is edited in place, member by member, so the user's comments
// and formatting survive. A full copy of the file is kept in data/ide-backups/ first.

import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir, rename, readdir, stat, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join, delimiter } from 'node:path';

export const EXTENSION_ID = 'anthropic.claude-code';
const KEY = 'claudeCode.environmentVariables';
const WRAPPER = 'claudeCode.claudeProcessWrapper';
// Variables that decide where Claude Code sends its traffic. Connect replaces them, disconnect restores them.
const MANAGED = new Set(['ANTHROPIC_BASE_URL', 'HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy',
  'NO_PROXY', 'no_proxy', 'NODE_EXTRA_CA_CERTS']);

// id, display name, macOS app bundles, CLI name, user-data folder name, extensions folder (under ~)
const IDES = [
  { id: 'vscode', name: 'VS Code', apps: ['Visual Studio Code.app', 'Code.app'], bin: 'code', dir: 'Code', ext: '.vscode/extensions' },
  { id: 'vscode-insiders', name: 'VS Code Insiders', apps: ['Visual Studio Code - Insiders.app'], bin: 'code-insiders', dir: 'Code - Insiders', ext: '.vscode-insiders/extensions' },
  { id: 'cursor', name: 'Cursor', apps: ['Cursor.app'], bin: 'cursor', dir: 'Cursor', ext: '.cursor/extensions' },
  { id: 'windsurf', name: 'Windsurf', apps: ['Windsurf.app'], bin: 'windsurf', dir: 'Windsurf', ext: '.windsurf/extensions' },
  { id: 'vscodium', name: 'VSCodium', apps: ['VSCodium.app'], bin: 'codium', dir: 'VSCodium', ext: '.vscode-oss/extensions' },
  { id: 'antigravity', name: 'Antigravity', apps: ['Antigravity.app'], bin: 'antigravity', dir: 'Antigravity', ext: '.antigravity/extensions' },
  { id: 'kiro', name: 'Kiro', apps: ['Kiro.app'], bin: 'kiro', dir: 'Kiro', ext: '.kiro/extensions' },
  { id: 'trae', name: 'Trae', apps: ['Trae.app'], bin: 'trae', dir: 'Trae', ext: '.trae/extensions' },
];
export const SUPPORTED = IDES.map(i => i.name);

function userDir(ide) {
  const home = homedir();
  if (platform() === 'darwin') return join(home, 'Library', 'Application Support', ide.dir, 'User');
  if (platform() === 'win32') return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), ide.dir, 'User');
  return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), ide.dir, 'User');
}

function findCli(ide) {
  if (platform() === 'darwin') {
    for (const root of ['/Applications', join(homedir(), 'Applications')]) {
      for (const app of ide.apps) {
        const p = join(root, app, 'Contents', 'Resources', 'app', 'bin', ide.bin);
        if (existsSync(p)) return { cli: p, app: join(root, app) };
      }
    }
  }
  const exts = platform() === 'win32' ? ['.cmd', '.exe', ''] : [''];
  for (const d of (process.env.PATH || '').split(delimiter)) {
    for (const e of exts) { const p = join(d, ide.bin + e); if (d && existsSync(p)) return { cli: p, app: null }; }
  }
  return { cli: null, app: null };
}

async function extensionVersion(ide) {
  try {
    const names = await readdir(join(homedir(), ide.ext));
    const hit = names.filter(n => n.toLowerCase().startsWith(EXTENSION_ID + '-')).sort().pop();
    return hit ? (hit.slice(EXTENSION_ID.length + 1).match(/^\d+(\.\d+)*/)?.[0] || 'installed') : null;
  } catch { return null; }
}

function runningApps() {
  if (platform() === 'win32') return Promise.resolve('');
  return new Promise(res => {
    const c = spawn('ps', ['-axo', 'comm='], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = ''; c.stdout.on('data', d => { out += d; });
    c.on('close', () => res(out)); c.on('error', () => res(''));
  });
}

// ── JSONC ────────────────────────────────────────────────────

// Index of the next significant character at or after i (skips whitespace and comments).
function skip(t, i) {
  for (;;) {
    while (i < t.length && /\s/.test(t[i])) i++;
    if (t.startsWith('//', i)) { const n = t.indexOf('\n', i); i = n < 0 ? t.length : n + 1; continue; }
    if (t.startsWith('/*', i)) { const n = t.indexOf('*/', i + 2); if (n < 0) throw new Error('unterminated comment'); i = n + 2; continue; }
    return i;
  }
}
function endOfString(t, i) {            // t[i] === '"'; returns the index after the closing quote
  for (let j = i + 1; j < t.length; j++) {
    if (t[j] === '\\') { j++; continue; }
    if (t[j] === '"') return j + 1;
  }
  throw new Error('unterminated string');
}
function endOfValue(t, i) {
  if (t[i] === '"') return endOfString(t, i);
  if (t[i] === '{' || t[i] === '[') {
    let depth = 0;
    for (let j = i; j < t.length;) {
      j = skip(t, j);
      const c = t[j];
      if (c === '"') { j = endOfString(t, j); continue; }
      if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') { depth--; if (depth === 0) return j + 1; }
      j++;
    }
    throw new Error('unbalanced brackets');
  }
  const m = /^[^,\s}\]\/]+/.exec(t.slice(i));
  if (!m) throw new Error(`unexpected character at ${i}`);
  return i + m[0].length;
}
// The top-level object and its members, with source offsets.
function scan(t) {
  const open = skip(t, 0);
  if (t[open] !== '{') throw new Error('settings.json is not a JSON object');
  const members = [];
  let i = skip(t, open + 1);
  while (t[i] !== '}') {
    if (t[i] !== '"') throw new Error(`unexpected character at ${i}`);
    const keyStart = i, keyEnd = endOfString(t, i);
    const key = JSON.parse(t.slice(keyStart, keyEnd));
    i = skip(t, keyEnd);
    if (t[i] !== ':') throw new Error(`expected ":" after ${key}`);
    const valueStart = skip(t, i + 1), valueEnd = endOfValue(t, valueStart);
    members.push({ key, keyStart, valueStart, valueEnd });
    i = skip(t, valueEnd);
    if (t[i] === ',') i = skip(t, i + 1);
    else if (t[i] !== '}') throw new Error(`expected "," or "}" after ${key}`);
  }
  return { open, close: i, members };
}
const stripJsonc = s => {
  let out = '';
  for (let i = 0; i < s.length;) {
    const j = skip(s, i);
    if (j > i) { out += ' '; i = j; continue; }
    if (s[i] === '"') { const e = endOfString(s, i); out += s.slice(i, e); i = e; continue; }
    out += s[i++];
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
};
const parseValue = src => JSON.parse(stripJsonc(src));

function indentOf(t, pos) {
  const ls = t.lastIndexOf('\n', pos - 1) + 1;
  return /^[ \t]*/.exec(t.slice(ls))[0];
}
function formatEntries(entries, indent) {
  if (!entries.length) return '[]';
  const step = indent.includes('\t') ? '\t' : ' '.repeat(Math.max(2, indent.length || 4));
  const inner = indent + (indent ? step.slice(0, indent.length) || step : step);
  return '[\n' + entries.map(e => `${inner}{ "name": ${JSON.stringify(e.name)}, "value": ${JSON.stringify(e.value)} }`).join(',\n') + `\n${indent}]`;
}
// Set (entries = array, or a string) or remove (entries = null) one member, leaving the rest of the text alone.
function setMember(t, entries, key = KEY) {
  const format = indent => typeof entries === 'string' ? JSON.stringify(entries) : formatEntries(entries, indent);
  if (!t.trim()) t = '{\n}\n';
  const { open, close, members } = scan(t);
  const idx = members.findIndex(m => m.key === key);
  if (entries === null) {
    if (idx < 0) return t;
    // Remove only the member itself (its own line when it has one) and one comma; comments stay.
    const m = members[idx];
    const nl = t.lastIndexOf('\n', m.keyStart - 1);
    const start = /^[ \t]*$/.test(t.slice(nl + 1, m.keyStart)) && nl >= 0 ? nl : m.keyStart;
    const after = skip(t, m.valueEnd);
    if (t[after] === ',') return t.slice(0, start) + t.slice(m.valueEnd, after) + t.slice(after + 1);
    let out = t.slice(0, start) + t.slice(m.valueEnd);
    if (idx > 0) {                                     // it was last: drop the comma after the previous member
      const pc = skip(out, members[idx - 1].valueEnd);
      if (out[pc] === ',') out = out.slice(0, pc) + out.slice(pc + 1);
    }
    return out;
  }
  if (idx >= 0) {
    const m = members[idx];
    return t.slice(0, m.valueStart) + format(indentOf(t, m.keyStart)) + t.slice(m.valueEnd);
  }
  const indent = members.length ? indentOf(t, members[members.length - 1].keyStart) : '    ';
  const member = `${JSON.stringify(key)}: ${format(indent)}`;
  if (!members.length) return t.slice(0, open + 1) + `\n${indent}${member}\n` + t.slice(close);
  const last = members[members.length - 1];
  const after = skip(t, last.valueEnd);
  const hasComma = t[after] === ',';
  let at = hasComma ? after + 1 : last.valueEnd;
  let lead = hasComma ? '' : ',';
  // Keep a comment that ends the last member's line on that line: insert after it.
  const eol = t.indexOf('\n', at);
  if (eol >= 0 && /^[ \t]*(\/\/.*)?\r?$/.test(t.slice(at, eol))) {
    if (!hasComma) { t = t.slice(0, at) + ',' + t.slice(at); lead = ''; }
    at = t.indexOf('\n', at);
    return t.slice(0, at) + `\n${indent}${member}` + t.slice(at);
  }
  return t.slice(0, at) + lead + `\n${indent}${member}` + t.slice(at);
}

// ── settings ─────────────────────────────────────────────────

async function readSettings(ide) {
  const path = join(userDir(ide), 'settings.json');
  let text = '';
  try { text = await readFile(path, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  let entries = null;
  if (text.trim()) {
    const m = scan(text).members.find(x => x.key === KEY);
    if (m) {
      const v = parseValue(text.slice(m.valueStart, m.valueEnd));
      entries = Array.isArray(v) ? v.filter(e => e && typeof e.name === 'string').map(e => ({ name: e.name, value: String(e.value ?? '') })) : [];
    }
  }
  return { path, text, entries };
}

function describe(entries, port) {
  const get = n => entries?.find(e => e.name === n)?.value;
  const base = get('ANTHROPIC_BASE_URL'), hp = get('HTTPS_PROXY') || get('https_proxy');
  const portOf = u => { try { return Number(new URL(u).port) || null; } catch { return null; } };
  const local = u => { try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(u).hostname); } catch { return false; } };
  if (base && local(base) && portOf(base) === port && !hp) return { state: 'connected', text: `Agent Pool · :${port}` };
  if (hp) return { state: 'other', text: local(hp) ? `Proxy :${portOf(hp)}${portOf(hp) === 3456 ? ' (main proxy)' : ''}` : `Proxy ${hp}` };
  if (base) return { state: 'other', text: `Base URL ${base}` };
  return { state: 'none', text: 'Direct (no proxy)' };
}

async function atomicWrite(path, text) {
  let mode = 0o644;
  try { mode = (await stat(path)).mode & 0o777; } catch {}
  const tmp = `${path}.agent-pool-${process.pid}.tmp`;
  await writeFile(tmp, text, { mode });
  await rename(tmp, path);
}

// ── public API ───────────────────────────────────────────────

export function createIde({ dataDir, port: getPort }) {
  const stateFile = join(dataDir, 'ide-state.json');
  const loadState = async () => { try { return JSON.parse(await readFile(stateFile, 'utf8')); } catch { return {}; } };
  const saveState = s => writeFile(stateFile, JSON.stringify(s, null, 2) + '\n');
  const byId = id => { const ide = IDES.find(i => i.id === id); if (!ide) throw new Error(`Unknown IDE: ${id}`); return ide; };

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
      const d = cur ? describe(cur.entries, port) : { state: 'none', text: '—' };
      out.push({
        id: ide.id, name: ide.name, cli: !!cli,
        running: !!app && ps.includes(app + '/'),
        extension: await extensionVersion(ide),
        settingsPath: join(userDir(ide), 'settings.json'),
        state: d.state, current: d.text, restorable: !!saved[ide.id], error,
      });
    }
    return { port, ides: out, supported: SUPPORTED };
  }

  function installExtension(cli) {
    return new Promise(res => {
      const c = spawn(cli, ['--install-extension', EXTENSION_ID], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined } });
      let out = '';
      const t = setTimeout(() => { c.kill('SIGTERM'); out += '\n(timed out after 3 minutes)'; }, 180_000);
      c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
      c.on('error', e => { clearTimeout(t); res({ ok: false, out: e.message }); });
      c.on('close', code => { clearTimeout(t); res({ ok: code === 0, out: out.trim() }); });
    });
  }

  async function backup(ide, text) {
    if (!text) return null;
    const dir = join(dataDir, 'ide-backups');
    await mkdir(dir, { recursive: true });
    const f = join(dir, `${ide.id}-${new Date().toISOString().replace(/[:.]/g, '-')}.settings.json`);
    await writeFile(f, text);
    return f;
  }

  async function connect(id) {
    const ide = byId(id), port = await getPort();
    if (!port) throw new Error('No proxy port in the config.');
    const log = [];
    if (!(await extensionVersion(ide))) {
      const { cli } = findCli(ide);
      if (!cli) log.push(`Claude Code extension is not installed and the ${ide.name} command line was not found: install "${EXTENSION_ID}" from the Extensions panel.`);
      else {
        log.push(`$ ${ide.bin} --install-extension ${EXTENSION_ID}`);
        const r = await installExtension(cli);
        if (r.out) log.push(r.out);
        if (!r.ok) log.push(`Could not install the extension automatically: install "${EXTENSION_ID}" from the ${ide.name} Extensions panel.`);
      }
    } else log.push(`Claude Code extension already installed (${await extensionVersion(ide)}).`);

    const cur = await readSettings(ide);
    const state = await loadState();
    // Keep the first snapshot: reconnecting must not overwrite the values from before Agent Pool.
    if (!state[ide.id]) state[ide.id] = { previous: cur.entries ? cur.entries.filter(e => MANAGED.has(e.name)) : null, keyExisted: !!cur.entries, at: new Date().toISOString() };
    const keep = (cur.entries || []).filter(e => !MANAGED.has(e.name));
    const next = [...keep, { name: 'ANTHROPIC_BASE_URL', value: `http://localhost:${port}` }];
    const text = setMember(cur.text, next);
    parseValue(text);                                            // never write something that no longer parses
    const bak = await backup(ide, cur.text);
    await mkdir(userDir(ide), { recursive: true });
    await atomicWrite(cur.path, text);
    await saveState(state);
    log.push(`Wrote ${KEY} in ${cur.path}: ANTHROPIC_BASE_URL=http://localhost:${port}`);
    if (bak) log.push(`Backup of the previous file: ${bak}`);
    return { ok: true, log };
  }

  async function disconnect(id) {
    const ide = byId(id);
    const cur = await readSettings(ide);
    const state = await loadState();
    const snap = state[ide.id];
    const keep = (cur.entries || []).filter(e => !MANAGED.has(e.name));
    const restored = [...keep, ...(snap?.previous || [])];
    const next = restored.length || snap?.keyExisted ? restored : null;
    const text = setMember(cur.text, next);
    parseValue(text);
    const bak = await backup(ide, cur.text);
    await atomicWrite(cur.path, text);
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
   * user set themselves is left alone. Returns the names of the IDEs where that is so.
   */
  async function wrap(program, ours) {
    const port = await getPort(), taken = [];
    for (const ide of IDES) {
      let cur; try { cur = await readSettings(ide); } catch { continue; }
      if (!cur.text.trim()) continue;
      const m = scan(cur.text).members.find(x => x.key === WRAPPER), now = m ? parseValue(cur.text.slice(m.valueStart, m.valueEnd)) : null;
      const want = program && describe(cur.entries, port).state === 'connected' ? program : null;
      if (now && now !== ours) { if (want) taken.push(ide.name); continue; }
      if ((now || null) === want) continue;
      const text = setMember(cur.text, want, WRAPPER);
      parseValue(text);
      await backup(ide, cur.text);
      await atomicWrite(cur.path, text);
    }
    return taken;
  }

  return { list, connect, disconnect, wrap };
}

// exported for tests
export const _jsonc = { scan, setMember, parseValue, describe };
