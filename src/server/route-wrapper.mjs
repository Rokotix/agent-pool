// Runs between an editor's Claude Code extension and Claude Code (the extension's own setting
// claudeCode.claudeProcessWrapper), so that a message from Telegram goes into the chat that is open there,
// the same way as one typed in the editor: a line of stream-json on Claude Code's input.
//
// Everything else passes through as it is. Without Agent Pool this only passes through, so the editor keeps
// working when the app is closed. Copied to the data folder: node built-ins only, no imports from the app.
//
//   route-wrapper.mjs <socket, or the file about the pipe> <claude> <arguments…>
import { spawn } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';

const [sock, bin, ...args] = process.argv.slice(2);
const flag = n => { const i = args.findIndex(a => a === n || a.startsWith(n + '=')); return i < 0 ? null : args[i].includes('=') ? args[i].slice(n.length + 1) : args[i + 1]; };
const NL = 10, PROOF_MS = 2000;
// With --fork-session the id is a new one, known when Claude Code says it.
let session = args.includes('--fork-session') ? null : flag('--resume') || flag('--session-id');
let child = null, link = null, busy = false, started = false, atLineStart = true, go = null;
const waiting = [];                        // what to do between the editor's lines; `send`: the key of a message
const ours = new Map();                    // request id -> what to do with its answer, which is not for the editor
let models = null, model = null, mode = flag('--permission-mode');

const tell = o => { if (link) link.write(JSON.stringify(o) + '\n'); };
/** Our lines go in between the editor's, never inside one, and not before its first. */
function flush() { while (child && started && (atLineStart || closed()) && waiting.length) waiting.shift()(); }
const closed = () => !child.stdin.writable, CLOSED = 'the chat was just closed in the editor. Send this again.';
/** @param then (error): once Claude Code's input has it, or never will */
const inject = (o, then) => closed() ? then?.(true) : child.stdin.write(JSON.stringify(o) + '\n', then);

/** The app takes a message back. One that Claude Code has already stays there. */
function withdraw({ drop, why }) {
  const i = waiting.findIndex(w => w.send === drop);
  if (i < 0) return;
  waiting.splice(i, 1);
  tell({ ack: drop, error: why || 'withdrawn' });
}
function command(m) {
  if (m.go) return go?.();
  if (m.drop) return withdraw(m);
  if (m.send) waiting.push(Object.assign(() => {
    const was = busy, done = e => tell(e ? { ack: m.send, error: CLOSED } : { ack: m.send, busy: was });
    inject({ type: 'user', uuid: randomUUID(), session_id: '', parent_tool_use_id: null, message: { role: 'user', content: m.content } }, done);
  }, { send: m.send }));
  if (m.interrupt) waiting.push(() => {
    const id = randomUUID(); ours.set(id, () => {});
    inject({ type: 'control_request', request_id: id, request: { subtype: 'interrupt' } });
  });
  if (m.setModel) waiting.push(() => {
    const id = randomUUID();
    ours.set(id, r => { if (r.subtype === 'success') model = r.response?.model || m.setModel; tell({ ack: m.n, model: r.subtype === 'success' ? model : null, error: r.error }); });
    inject({ type: 'control_request', request_id: id, request: { subtype: 'set_model', model: m.setModel } });
  });
  // Effort, ultracode, mode: set for this session only, then read back, since what it does not know is passed over in silence.
  if (m.state) waiting.push(() => {
    const ask = (request, then) => { const id = randomUUID(); ours.set(id, then); inject({ type: 'control_request', request_id: id, request }); };
    const todo = [], { mode: to, ...settings } = m.state;
    if (Object.keys(settings).length) todo.push({ subtype: 'apply_flag_settings', settings });
    if (to) todo.push({ subtype: 'set_permission_mode', mode: to });
    const next = () => {
      const q = todo.shift();
      if (q) return ask(q, r => { if (r.subtype !== 'success') return tell({ ack: m.n, error: r.error || 'refused' }); if (r.response?.mode) mode = r.response.mode; next(); });
      ask({ subtype: 'get_settings' }, r => { const a = r.response?.applied || {}; tell({ ack: m.n, state: { effort: a.effort ?? null, ultracode: !!a.ultracode, ultracodeOk: !!a.ultracodeAvailable, mode: mode === 'manual' ? 'default' : mode } }); });
    };
    next();
  });
  flush();
}
/** Where the app is. On Windows a file says it (see editor-door.mjs), null while there is none. */
function door() {
  if (!sock.endsWith('.json')) return { path: sock };
  try {
    const { path, key } = JSON.parse(readFileSync(sock, 'utf8'));
    return path && key ? { path, key } : null;
  } catch { return null; }
}
function dial(first) {
  const at = door(), s = at && connect(at.path), nonce = randomUUID();
  const over = () => {
    if (link === s) link = null;
    if (first) go?.();
    setTimeout(dial, 3000).unref();
  };
  if (!s) return over();
  // `turns`: this says when a turn begins and ends. A tab may run an older copy that does not.
  const greet = () => {
    link = s;
    tell({ hello: 1, turns: 1, session, pid: process.pid, starting: !child, models, model });
  };
  /** Somebody else can have made a pipe with that name: only one that has the key is listened to. */
  function prove() {
    s.write(JSON.stringify({ prove: nonce }) + '\n');
    setTimeout(() => { if (link !== s) s.destroy(); }, PROOF_MS).unref();
  }
  function hear(m) {
    if (link === s) return command(m);
    if (m.proof === createHmac('sha256', at.key).update(`app ${nonce}`).digest('hex')) greet();
    else s.destroy();
  }
  let buf = '';
  s.setEncoding('utf8');
  s.on('connect', () => at.key ? prove() : greet());
  s.on('data', d => { buf += d; const ls = buf.split('\n'); buf = ls.pop(); for (const l of ls) { try { hear(JSON.parse(l)); } catch { /* not for us */ } } });
  s.on('error', () => {});
  s.on('close', over);
}

/** What Claude Code says, line by line: which chat this is, whether it is at work. False: ours, not the editor's. */
function heard(line) {
  // Most lines are pieces of an answer being written: known by their beginning. The others are read whole.
  if (line.subarray(0, 40).includes('"type":"stream_event"')) { busy = true; return true; }
  let m; try { m = JSON.parse(line); } catch { return true; }
  if (m.type === 'result' || m.type === 'assistant' || (m.type === 'user' && m.isReplay)) {
    tell({ moved: 1, ended: m.type === 'result' });
  }
  if (m.type === 'result') busy = false;
  else if (m.type === 'assistant') busy = true;
  else if (m.type === 'system' && m.permissionMode && m.subtype !== 'init') mode = m.permissionMode;
  else if (m.type === 'system' && m.subtype === 'init') {
    busy = true; mode = m.permissionMode || mode;
    tell({ begun: 1 });
    if (m.session_id && m.session_id !== session) { session = m.session_id; tell({ session }); }
    if (m.model && m.model !== model) { model = m.model; tell({ model }); }
  } else if (m.type === 'control_response') {
    const r = m.response || {}, mine = ours.get(r.request_id);
    if (mine) { ours.delete(r.request_id); mine(r); return false; }
    // The editor's first question: Claude Code answers with the models there are.
    if (r.response?.current_permission_mode) mode = r.response.current_permission_mode;
    if (Array.isArray(r.response?.models)) { models = r.response.models.map(x => ({ value: x.value, id: x.resolvedModel, name: x.displayName, about: x.description, efforts: x.supportsEffort === false ? [] : x.supportedEffortLevels })); tell({ models }); }
  }
  return true;
}

const full = new Set();
/** Stops reading `from` until `to` has room again: asked once, however many lines come before that. */
function hold(from, to) {
  if (full.has(to)) return;
  full.add(to);
  from.pause();
  to.once('drain', () => { full.delete(to); from.resume(); });
}
function start() {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(bin, args, { stdio: ['pipe', 'pipe', 'inherit'], env, windowsHide: true });
  child.on('error', e => { console.error(e.message); process.exit(127); });
  child.stdin.on('error', () => {});
  process.stdin.on('data', d => {
    if (!d.length) return;
    started = true; atLineStart = d[d.length - 1] === NL;
    if (!child.stdin.write(d)) hold(process.stdin, child.stdin);
    flush();
  });
  const end = () => {
    child.stdin.end();
    flush();                  // what still waits is answered: it is not taken any more
  };
  process.stdin.on('end', end);
  process.stdin.on('error', end);
  let rest = [];
  const out = b => { if (!process.stdout.write(b)) hold(child.stdout, process.stdout); };
  child.stdout.on('data', d => {
    for (let i; (i = d.indexOf(NL)) >= 0; d = d.subarray(i + 1)) {
      const line = Buffer.concat([...rest, d.subarray(0, i + 1)]); rest = [];
      if (heard(line)) out(line);
    }
    if (d.length) rest.push(d);
  });
  child.stdout.on('end', () => { if (rest.length) out(Buffer.concat(rest)); });
  process.stdout.on('error', () => child.kill());
  child.on('close', (code, signal) => {
    // Everything said is handed over before this ends.
    process.stdout.write('', () => { if (signal) { process.removeAllListeners(signal); process.kill(process.pid, signal); setTimeout(() => process.exit(1), 200); } else process.exit(code ?? 1); });
  });
}
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => { if (child) child.kill(s); else process.exit(1); });

// A message from Telegram may be running in this very chat, in the background: the app says when it is over.
await new Promise(r => { go = r; dial(true); setTimeout(r, session ? 60_000 : 500); });
go = null;
start();
