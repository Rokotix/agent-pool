// Where Claude Code is on this computer. The engine loads this file too (engine/src/claude-finder.js), so it imports
// only what Node has built in.

import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

const WIN = process.platform === 'win32';

/** The path of the program, or null. Looked for each time: an update of the extension moves it. */
export function findClaude() {
  const home = homedir(), bin = WIN ? 'claude.exe' : 'claude';
  const dirs = [...(process.env.PATH || '').split(delimiter), join(home, '.local', 'bin'), join(home, '.claude', 'local'),
    ...(WIN ? [] : ['/opt/homebrew/bin', '/usr/local/bin'])];
  for (const d of dirs) if (d && existsSync(join(d, bin))) return join(d, bin);
  // The extension of an editor brings its own. VS Code first, then any other editor that has it.
  let hidden = [];
  try { hidden = readdirSync(home).filter(n => n.startsWith('.') && n !== '.vscode').sort(); } catch { /* only VS Code is looked at */ }
  for (const e of ['.vscode', ...hidden]) {
    const root = join(home, e, 'extensions');
    let names = [];
    try { names = readdirSync(root).filter(n => n.startsWith('anthropic.claude-code-')); } catch { continue; }
    for (const n of names.sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))) {
      const f = join(root, n, 'resources', 'native-binary', bin);
      if (existsSync(f)) return f;
    }
  }
  return null;
}
