// The agent chats running through the pool, and their answers as they are written.
//
// The proxy knows the session id of every request (/teamclaude/chats). Claude Code and Codex, in a
// terminal or an IDE, keep each session in a transcript on this machine under that same id. This joins
// the two: which chats are in the pool, what they are called, where they run, their steps and the final
// answer of each turn. Transcripts are only read. A chat on another device has none here: see tap.mjs.

import { inWords } from './words.mjs';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;   // ids come from request headers and go into paths
const TAIL = 512 * 1024;             // read at first sight, for the name and the folder
const CHUNK = 8 * 1024 * 1024;
const MISS_MS = 20_000;              // how long "no transcript" is believed
const NEW_MS = 60_000;               // but a chat this new may just not have written it yet

const claudeDir = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');
const codexDir = () => join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions');
const dirs = async d => (await readdir(d, { withFileTypes: true }).catch(() => [])).filter(e => e.isDirectory()).map(e => e.name);
const clean = s => typeof s === 'string' ? s.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 100) : '';

async function findClaude(id) {
  const root = claudeDir();
  const hits = await Promise.all((await dirs(root)).map(async d => {
    const file = join(root, d, `${id}.jsonl`);
    return stat(file).then(s => ({ file, at: s.mtimeMs }), () => null);
  }));
  // The same session can be in two folders after a move; the live one is the newest.
  return hits.filter(Boolean).sort((a, b) => b.at - a.at)[0]?.file ?? null;
}
async function findCodex(id) {
  // sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl, under the day the chat began: newest first.
  const root = codexDir(), down = async d => (await dirs(d)).sort().reverse();
  for (const y of await down(root)) for (const m of await down(join(root, y))) for (const d of await down(join(root, y, m))) {
    const hit = (await readdir(join(root, y, m, d)).catch(() => [])).find(n => n.endsWith(`-${id}.jsonl`));
    if (hit) return join(root, y, m, d, hit);
  }
  return null;
}

/**
 * What one transcript line says: { name?, auto?, cwd?, where?, answer?, steps?, results? }. `answer` is
 * the end of a turn, `steps` what the agent does on the way: { text, full } or { tool, input, id }.
 */
export function readLine(kind, line) {
  // Most lines are large tool results: skip them before paying for JSON.parse.
  if (kind === 'claude' && /"type":"user"/.test(line) && !/"isSidechain":true/.test(line)) {
    const results = [...line.matchAll(/"tool_use_id":"([^"]+)"/g)].map(m => m[1]);
    return results.length ? { results } : null;
  }
  if (kind === 'claude' ? !/"type":"(assistant|custom-title|ai-title)"/.test(line) : !/"type":"(session_meta|task_complete|turn_context|function_call|custom_tool_call)"|"phase":"commentary"/.test(line)) return null;
  let o; try { o = JSON.parse(line); } catch { return null; }
  const at = Date.parse(o.timestamp) || 0;
  if (kind === 'claude') {
    if (o.type === 'custom-title') return { name: clean(o.customTitle) };
    if (o.type === 'ai-title') return { auto: clean(o.aiTitle) };
    if (o.type !== 'assistant' || o.isSidechain) return null;
    const out = { cwd: o.cwd, oneOff: o.entrypoint === 'sdk-cli', where: o.entrypoint === 'cli' ? 'CLI' : /vscode/i.test(o.entrypoint || '') ? 'IDE' : 'App' };
    const m = o.message || {};
    if (m.stop_reason && m.stop_reason !== 'tool_use' && m.stop_reason !== 'pause_turn' && Array.isArray(m.content)) {
      const text = m.content.filter(b => b?.type === 'text').map(b => b.text).join('\n\n').trim();
      if (text) out.answer = { text, at };
    } else if (Array.isArray(m.content)) {
      out.steps = m.content.flatMap(b => b?.type === 'tool_use' ? [{ tool: b.name, input: b.input, id: b.id, at }]
        : b?.type === 'text' && m.stop_reason && clean(b.text) ? [{ text: clean(b.text), full: b.text.trim(), at }] : []);
    }
    return out;
  }
  const p = o.payload || {};
  if (o.type === 'session_meta') return { cwd: p.cwd, where: p.source === 'vscode' ? 'IDE' : p.source === 'cli' || p.source === 'exec' ? 'CLI' : 'App' };
  if (o.type === 'turn_context') return { cwd: p.cwd };
  if (p.type === 'function_call' || p.type === 'custom_tool_call') return { steps: [{ tool: p.name || 'Tool', input: p.arguments ?? p.input, at }] };
  if (p.type === 'message' && p.phase === 'commentary') {
    const full = (p.content || []).map(c => c?.text || '').join('\n').trim(), text = clean(full);
    return text ? { steps: [{ text, full, at }] } : null;
  }
  if (p.type === 'task_complete' && typeof p.last_agent_message === 'string' && p.last_agent_message.trim()) {
    return { answer: { text: p.last_agent_message.trim(), at } };
  }
  return null;
}

const strip = t => t.replace(/<(ide_[a-z_]+|system-reminder|command-[a-z]+|local-command-[a-z]+|task-notification)>[\s\S]*?<\/\1>/g, '')
  .replace(/<\/?pasted_content[^>]*>/g, '').trim();
/** What the user wrote, without what the CLIs put around it; null for any other line. */
export function readUser(kind, line) {
  if (kind === 'claude' ? !/"type":"(user|queued_command|queue-operation)"/.test(line) : !/"role":"user"/.test(line)) return null;
  let o; try { o = JSON.parse(line); } catch { return null; }
  const at = Date.parse(o.timestamp) || 0;
  let parts;
  if (kind === 'claude') {
    // Typed while the agent was at work: written down at once here, and again when the agent takes it.
    const queued = o.type === 'queue-operation' && o.operation === 'enqueue' && typeof o.content === 'string';
    if (queued) { const text = strip(o.content); return text ? { text, at, queued: true } : null; }
    const w = o.type === 'attachment' && o.attachment;      // written while the agent was at work
    if (w && w.type === 'queued_command' && w.commandMode === 'prompt' && !w.isMeta) o = { ...o, type: 'user', origin: w.origin, message: { content: w.prompt } };
    if (o.type !== 'user' || o.isSidechain || o.isMeta || o.isCompactSummary || (o.origin?.kind && o.origin.kind !== 'human')) return null;
    const c = o.message?.content;
    parts = typeof c === 'string' ? [c] : Array.isArray(c) ? c.map(b => b?.type === 'text' ? b.text : b?.type === 'image' ? '[image]' : '') : [];
  } else {
    const p = o.payload || {};
    if (p.type !== 'message' || p.role !== 'user' || !Array.isArray(p.content)) return null;
    parts = p.content.map(c => c?.type === 'input_image' ? '[image]' : c?.text || '').filter(t => !/^\s*(<(environment_context|user_instructions|permissions|turn_aborted)|# AGENTS\.md)/.test(t));
  }
  const text = strip(parts.join('\n'));
  if (/^\[Request interrupted by user[^\]]*\]$/.test(text)) return { stopped: true, at };
  return text ? { text, at, oneOff: o.entrypoint === 'sdk-cli', cwd: o.cwd } : null;
}

export function createChats({ getSessions, onAnswer, onUser, onStep, onResult }) {
  // session id -> chat. Kept a day after the proxy last knew it, with how far it was read: a chat that
  // comes back (an hour idle, a proxy restart) must not have its old answers reported again.
  const known = new Map();
  const missed = new Map();   // session id -> { first, last }: when no transcript was found
  let running = null;

  async function readPart(file, from, to) {
    const h = await open(file, 'r');
    try {
      const buf = Buffer.alloc(to - from);
      const { bytesRead } = await h.read(buf, 0, buf.length, from);
      return buf.subarray(0, bytesRead);
    } finally { await h.close(); }
  }

  /** Reads what was added to the transcript; only whole lines are taken. */
  async function follow(c) {
    const { size } = await stat(c.file);
    const first = c.offset == null;
    if (first && size > TAIL && c.kind === 'codex') {   // its first line says where it runs
      const head = (await readPart(c.file, 0, TAIL)).toString('utf8');
      take(c, head.slice(0, Math.max(0, head.indexOf('\n'))));
    }
    if (first || size < c.offset) c.offset = Math.max(0, size - TAIL);
    let partial = first && c.offset > 0;                // starts in the middle of a line
    while (c.offset < size) {
      const buf = await readPart(c.file, c.offset, Math.min(size, c.offset + CHUNK));
      const end = buf.lastIndexOf(10);
      if (end < 0) { if (buf.length < CHUNK) break; c.offset += buf.length; partial = true; continue; }
      const lines = buf.subarray(0, end).toString('utf8').split('\n');
      if (partial) { lines.shift(); partial = false; }
      for (const l of lines) take(c, l);
      c.offset += end + 1;
    }
  }
  function take(c, line) {
    // Tool results are the user's lines too, and large: not looked into.
    const u = line && onUser && !line.includes('"tool_use_id"') && readUser(c.kind, line);
    if (u?.cwd) c.cwd ??= u.cwd;
    const early = u?.text && !u.queued ? (c.early ??= []).indexOf(u.text) : -1;
    if (u?.stopped) onUser(view(c), u);
    if (early >= 0) c.early.splice(early, 1);                 // reported when it was typed
    else if (u?.queued) { if (!c.oneOff) { (c.early ??= []).push(u.text); if (c.early.length > 20) c.early.shift(); onUser(view(c), u); } }
    else if (u?.text && !u.oneOff) onUser(view(c), u);
    const r = line && readLine(c.kind, line);
    if (!r) return;
    if (r.name) c.name = r.name;
    if (r.auto) c.auto = r.auto;
    if (r.cwd) c.cwd = r.cwd;
    if (r.where) c.where = r.where;
    if (r.oneOff != null) c.oneOff = r.oneOff;
    for (const s of r.steps || []) {
      if (s.id) { c.calls ??= new Map(); c.calls.set(s.id, s); if (c.calls.size > 50) c.calls.delete(c.calls.keys().next().value); }
      onStep?.(view(c), { text: s.tool ? inWords(s.tool, s.input) : s.text, full: s.full, at: s.at });
    }
    for (const id of r.results || []) { const s = c.calls?.get(id); if (s) { c.calls.delete(id); onResult?.(c.id, s); } }
    if (r.answer) { c.answeredAt = r.answer.at; onAnswer(view(c), r.answer); }
  }
  const view = c => ({
    id: c.id, agent: c.kind === 'codex' ? 'Codex' : 'Claude',
    where: c.oneOff ? null : c.where || null,   // a one-off run is not open anywhere
    title: c.name || c.auto || '', project: c.cwd ? basename(c.cwd.replace(/[\\/]+$/, '').replace(/\\/g, '/')) : '',
    active: c.active, lastSeen: c.lastSeen, answeredAt: c.answeredAt ?? null,
  });

  async function scan() {
    const live = new Map();
    for (const s of await getSessions()) {
      if (!ID.test(s.session || '')) continue;
      const e = live.get(s.session);     // one client session can be several conversations (subagents)
      live.set(s.session, { active: !!(e?.active || s.active), lastSeen: Math.max(e?.lastSeen || 0, s.lastSeen || 0) });
    }
    for (const [id, c] of known) if (!(c.live = live.has(id)) && Date.now() - c.lastSeen > 24 * 3600_000) known.delete(id);
    for (const id of missed.keys()) if (!live.has(id)) missed.delete(id);
    for (const [id, s] of live) {
      let c = known.get(id);
      if (!c?.file) {
        const m = missed.get(id);
        if (m && m.last - m.first >= NEW_MS && Date.now() - m.last < MISS_MS) continue;
        const claude = await findClaude(id), file = claude || await findCodex(id);
        if (!file) { missed.set(id, { first: m?.first ?? Date.now(), last: Date.now() }); continue; }
        known.set(id, c = { offset: null, ...c, id, file, kind: claude ? 'claude' : 'codex' });
      }
      Object.assign(c, s, { live: true });
      try { await follow(c); } catch { c.file = null; }   // moved or removed: looked up again next time
    }
  }

  return {
    /** Where a chat is kept: { file, cwd, kind, oneOff }, or null. oneOff: last run by `claude -p`, so not open. */
    source: id => { const c = known.get(id); return c?.file ? { file: c.file, cwd: c.cwd, kind: c.kind, oneOff: c.oneOff } : null; },
    /** One chat, also when the proxy has not seen it lately; null when it is not known. */
    get: id => { const c = known.get(id); return c ? view(c) : null; },
    /**
     * The conversation, oldest first: { turns: [{ user?, answer?, stopped?, at }], steps } where `steps` is what the
     * agent did since its last answer. Null when the chat is not known.
     */
    async conversation(id) {
      const c = known.get(id); if (!c?.file) return null;
      const { size } = await stat(c.file), from = Math.max(0, size - CHUNK);
      const lines = (await readPart(c.file, from, size)).toString('utf8').split('\n');
      if (from) lines.shift();
      const turns = []; let steps = [];
      for (const l of lines) {
        if (!l) continue;
        const q = readUser(c.kind, l), u = q?.queued ? null : q, r = q ? null : readLine(c.kind, l);
        if (u?.stopped) { if (turns.length) turns.at(-1).stopped = true; steps = []; }
        else if (u) { turns.push({ user: u.text, at: u.at }); steps = []; }
        else if (r?.answer) {
          const t = turns.at(-1);
          if (t && !t.answer) t.answer = r.answer.text; else turns.push({ answer: r.answer.text, at: r.answer.at });
          steps = [];
        } else for (const s of r?.steps || []) steps.push(s.tool ? inWords(s.tool, s.input) : s.text);
      }
      return { turns, steps: steps.slice(-5) };
    },
    /** Looks once; calls that overlap share one look. */
    scan: () => running ??= scan().finally(() => { running = null; }),
    list: () => [...known.values()].filter(c => c.live).map(view).sort((a, b) => b.lastSeen - a.lastSeen),
  };
}
