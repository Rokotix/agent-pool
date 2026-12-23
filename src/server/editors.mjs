// The editors that can run the Claude Code extension: where they are, where they keep their settings, and
// the extension in them.

import { spawn } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join, delimiter } from 'node:path';

export const EXTENSION_ID = 'anthropic.claude-code';

// id, display name, macOS app bundles, CLI name, user-data folder name, extensions folder (under ~)
export const IDES = [
  { id: 'vscode', name: 'VS Code', apps: ['Visual Studio Code.app', 'Code.app'], bin: 'code', dir: 'Code', ext: '.vscode/extensions' },
  {
    id: 'vscode-insiders', name: 'VS Code Insiders', apps: ['Visual Studio Code - Insiders.app'],
    bin: 'code-insiders', dir: 'Code - Insiders', ext: '.vscode-insiders/extensions',
  },
  { id: 'cursor', name: 'Cursor', apps: ['Cursor.app'], bin: 'cursor', dir: 'Cursor', ext: '.cursor/extensions' },
  { id: 'windsurf', name: 'Windsurf', apps: ['Windsurf.app'], bin: 'windsurf', dir: 'Windsurf', ext: '.windsurf/extensions' },
  { id: 'vscodium', name: 'VSCodium', apps: ['VSCodium.app'], bin: 'codium', dir: 'VSCodium', ext: '.vscode-oss/extensions' },
  {
    id: 'antigravity', name: 'Antigravity', apps: ['Antigravity.app'],
    bin: 'antigravity', dir: 'Antigravity', ext: '.antigravity/extensions',
  },
  { id: 'kiro', name: 'Kiro', apps: ['Kiro.app'], bin: 'kiro', dir: 'Kiro', ext: '.kiro/extensions' },
  { id: 'trae', name: 'Trae', apps: ['Trae.app'], bin: 'trae', dir: 'Trae', ext: '.trae/extensions' },
];
export const SUPPORTED = IDES.map(i => i.name);

export function userDir(ide) {
  const home = homedir();
  if (platform() === 'darwin') return join(home, 'Library', 'Application Support', ide.dir, 'User');
  if (platform() === 'win32') return join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), ide.dir, 'User');
  return join(process.env.XDG_CONFIG_HOME || join(home, '.config'), ide.dir, 'User');
}

export function findCli(ide) {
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
    for (const e of exts) {
      const p = join(d, ide.bin + e);
      if (d && existsSync(p)) return { cli: p, app: null };
    }
  }
  return { cli: null, app: null };
}

export async function extensionVersion(ide) {
  try {
    const names = await readdir(join(homedir(), ide.ext));
    const hit = names.filter(n => n.toLowerCase().startsWith(EXTENSION_ID + '-')).sort().pop();
    return hit ? (hit.slice(EXTENSION_ID.length + 1).match(/^\d+(\.\d+)*/)?.[0] || 'installed') : null;
  } catch { return null; }
}

export function runningApps() {
  if (platform() === 'win32') return Promise.resolve('');
  return new Promise(res => {
    const c = spawn('ps', ['-axo', 'comm='], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    c.stdout.on('data', d => { out += d; });
    c.on('close', () => res(out));
    c.on('error', () => res(''));
  });
}

export function installExtension(cli) {
  return new Promise(res => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: undefined };
    const c = spawn(cli, ['--install-extension', EXTENSION_ID], { stdio: ['ignore', 'pipe', 'pipe'], env });
    let out = '';
    const t = setTimeout(() => {
      c.kill('SIGTERM');
      out += '\n(timed out after 3 minutes)';
    }, 180_000);
    c.stdout.on('data', d => { out += d; });
    c.stderr.on('data', d => { out += d; });
    c.on('error', e => {
      clearTimeout(t);
      res({ ok: false, out: e.message });
    });
    c.on('close', code => {
      clearTimeout(t);
      res({ ok: code === 0, out: out.trim() });
    });
  });
}
