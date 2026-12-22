// Global rules: one set of instructions for every agent that goes through the pool.
//
// The text is kept in data/rules.json. The proxy reads that file (engine/src/pool-rules.js) and adds
// the rules to every request, so they hold for any agent on any machine using the pool, at once.
//
// Versions up to 0.1.3 wrote the rules into ~/.claude/CLAUDE.md and ~/.codex/AGENTS.md instead. Saving
// removes that block, so agents do not get the rules twice; the rest of those files is left alone.

import { readFile, writeFile, mkdir, rename, stat, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const BLOCK = /\n*<!-- agent-pool:rules:start[^\n]*-->\n[\s\S]*?\n<!-- agent-pool:rules:end -->\n?/;
const OLD_FILES = {
  claude: () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'CLAUDE.md'),
  codex: () => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'AGENTS.md'),
};
const MAX_RULES = 64 * 1024;

const normalize = t => String(t ?? '').replace(/\r\n/g, '\n').trim();

async function atomicWrite(p, text, mode = 0o600) {
  const tmp = `${p}.agent-pool-${process.pid}.tmp`;
  await writeFile(tmp, text, { mode });
  await rename(tmp, p);
}

export const rulesFile = dataDir => join(dataDir, 'rules.json');

export function createRules({ dataDir, readOnly = false }) {
  const store = rulesFile(dataDir);

  async function removeOldBlocks() {
    for (const [id, file] of Object.entries(OLD_FILES)) {
      let path, before;
      try { path = await realpath(file()); before = await readFile(path, 'utf8'); } catch { continue; }
      if (!BLOCK.test(before)) continue;
      const dir = join(dataDir, 'rules-backups');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${id}-${new Date().toISOString().replace(/[:.]/g, '-')}.md`), before);
      const rest = before.replace(BLOCK, '\n').trim();
      await atomicWrite(path, rest ? rest + '\n' : '', (await stat(path)).mode & 0o777);
    }
  }

  async function get() {
    try { const j = JSON.parse(await readFile(store, 'utf8')); return { text: normalize(j.text), updatedAt: j.updatedAt ?? null, readOnly }; }
    catch { return { text: '', updatedAt: null, readOnly }; }
  }

  return {
    get,
    async save({ text }) {
      if (readOnly) throw new Error('Rules are disabled in demo mode.');
      const body = normalize(text);
      if (body.length > MAX_RULES) throw new Error('Rules are too long (64 KB at most).');
      await mkdir(dataDir, { recursive: true });
      await atomicWrite(store, JSON.stringify({ text: body, updatedAt: new Date().toISOString() }, null, 2) + '\n');
      await removeOldBlocks();
      return get();
    },
  };
}
