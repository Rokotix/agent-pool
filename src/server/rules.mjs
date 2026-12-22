// Global rules: one set of instructions every agent session on this machine follows.
//
// Claude Code reads ~/.claude/CLAUDE.md and Codex reads ~/.codex/AGENTS.md at the start of every
// session (CLI and IDE extension alike). Agent Pool keeps its rules in a marked block inside those
// files and never touches anything outside the block, so the user's own instructions stay as they
// are. The rules text itself is kept in data/rules.json; a copy of a file is saved before each change.

import { readFile, writeFile, mkdir, rename, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';

const START = '<!-- agent-pool:rules:start (managed by Agent Pool; edit these rules in the app) -->';
const END = '<!-- agent-pool:rules:end -->';
const BLOCK = /\n*<!-- agent-pool:rules:start[^\n]*-->\n[\s\S]*?\n<!-- agent-pool:rules:end -->\n?/;

export const TARGETS = {
  claude: { label: 'Claude Code', path: () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'CLAUDE.md') },
  codex: { label: 'Codex', path: () => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'AGENTS.md') },
};
const MAX_RULES = 64 * 1024;

const normalize = t => String(t ?? '').replace(/\r\n/g, '\n').trim();

function blockOf(text) {
  const m = BLOCK.exec(text);
  if (!m) return null;
  const inner = m[0].replace(/^\n*[^\n]*\n/, '').replace(/\n<!-- agent-pool:rules:end -->\n?$/, '');
  return normalize(inner);
}

// The file text with the block set to `rules`, or removed when rules is empty.
export function withRules(text, rules) {
  const body = normalize(rules);
  const stripped = text.replace(BLOCK, '\n');
  const base = stripped.replace(/\s+$/, '');
  if (!body) return base ? base + '\n' : '';
  const block = `${START}\n${body}\n${END}\n`;
  if (BLOCK.test(text)) return text.replace(BLOCK, m => (m.startsWith('\n') ? '\n\n' : '') + block);
  return base ? `${base}\n\n${block}` : block;
}

async function readText(p) {
  try { return await readFile(p, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
async function atomicWrite(p, text) {
  await mkdir(dirname(p), { recursive: true });
  let mode = 0o644;
  try { mode = (await stat(p)).mode & 0o777; } catch {}
  const tmp = `${p}.agent-pool-${process.pid}.tmp`;
  await writeFile(tmp, text, { mode });
  await rename(tmp, p);
}

export function createRules({ dataDir, readOnly = false }) {
  const store = join(dataDir, 'rules.json');
  const load = async () => {
    try { const j = JSON.parse(await readFile(store, 'utf8')); return { text: normalize(j.text), targets: { claude: !!j.targets?.claude, codex: !!j.targets?.codex }, updatedAt: j.updatedAt ?? null }; }
    catch { return { text: '', targets: { claude: true, codex: true }, updatedAt: null }; }
  };

  async function status(saved) {
    const out = [];
    for (const [id, t] of Object.entries(TARGETS)) {
      const path = t.path();
      const text = await readText(path).catch(() => null);
      const current = text == null ? null : blockOf(text);
      const own = text == null ? 0 : normalize(text.replace(BLOCK, '\n')).length;
      out.push({
        id, label: t.label, path, display: path.startsWith(homedir()) ? '~' + path.slice(homedir().length) : path, exists: text != null, applied: current != null,
        inSync: saved.targets[id] ? current === saved.text || (!saved.text && current == null) : current == null,
        ownContent: own > 0,
      });
    }
    return out;
  }

  return {
    async get() { const saved = await load(); return { ...saved, readOnly, files: await status(saved) }; },
    async save({ text, targets }) {
      if (readOnly) throw new Error('Demo mode: rules are not written to your real agent files.');
      const body = normalize(text);
      if (body.length > MAX_RULES) throw new Error('Rules are too long (64 KB at most).');
      if (body.includes('agent-pool:rules:')) throw new Error('Rules cannot contain the Agent Pool block markers.');
      const want = { claude: !!targets?.claude, codex: !!targets?.codex };
      const log = [];
      for (const [id, t] of Object.entries(TARGETS)) {
        const path = t.path();
        const before = await readText(path);
        const after = withRules(before ?? '', want[id] ? body : '');
        if ((before ?? '') === after) continue;
        if (before != null) {
          const dir = join(dataDir, 'rules-backups');
          await mkdir(dir, { recursive: true });
          await writeFile(join(dir, `${id}-${new Date().toISOString().replace(/[:.]/g, '-')}.md`), before);
        }
        await atomicWrite(path, after);
        log.push(want[id] && body ? `${t.label}: rules written to ${path}` : `${t.label}: rules removed from ${path}`);
      }
      const saved = { text: body, targets: want, updatedAt: new Date().toISOString() };
      await mkdir(dataDir, { recursive: true });
      await writeFile(store, JSON.stringify(saved, null, 2) + '\n');
      if (!log.length) log.push('Nothing to change: the files already match.');
      return { ...saved, readOnly, files: await status(saved), log };
    },
  };
}
