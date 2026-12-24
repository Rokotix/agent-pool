// The small extension Agent Pool puts into connected editors. A Claude Code chat that was open before Telegram was linked
// runs in a process that nothing can write to. Opened again in its tab, it is started through Agent Pool's program.
//
// Agent Pool writes what it asks for into the folder `reopen` beside that program, and gets the answer there. For an editor
// that was just connected it has windows loaded again (switch.js). Nothing else: no network, and one program, for the time unused.
const { execFile } = require('node:child_process');
const { readdir, readFile, rename, writeFile } = require('node:fs/promises');
const { basename, dirname, join } = require('node:path');
const vscode = require('vscode');
const { agentPool } = require('./package.json');
const { createSwitch } = require('./switch.js');

const LOOK_MS = 1000, SHOWN_MS = 400, RELOAD = 'reload';
const QUIET_MS = 10_000;        // the window is in front, but nobody touches the computer
const BEHIND_MS = 2000;         // another program is in front: whoever wrote the message is not typing here
const PATIENT = { quiet: 60_000, behind: 15_000 };   // for a change nobody waits for: text typed and not sent would be lost
const OPEN = 'claude-vscode.editor.open', CHAT = /claudeVSCodePanel/, ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const sleep = ms => new Promise(done => { setTimeout(done, ms); });
const groups = () => vscode.window.tabGroups, front = () => groups().activeTabGroup.activeTab;
const isChat = tab => CHAT.test(tab?.input?.viewType || '');
const allTabs = () => groups().all.flatMap(group => group.tabs);
const place = tab => tab && `${tab.group.viewColumn}/${tab.group.tabs.indexOf(tab)}`;
const show = (id, column) => vscode.commands.executeCommand(OPEN, id, undefined, column, undefined, undefined, { programmatic: true });

/** Where Agent Pool asks, known from the setting that starts its program. Null while that is not in place. */
function folder() {
  const program = vscode.workspace.getConfiguration('claudeCode').inspect('claudeProcessWrapper')?.globalValue;
  if (typeof program !== 'string' || !/^claude-in-editor\.(sh|exe)$/.test(basename(program))) return null;
  return join(dirname(program), 'reopen');
}

let usedAt = Date.now();
/** Notes all the time that the window is in front, not only when something is asked. */
function noteUse() {
  if (vscode.window.state.focused) usedAt = Date.now();
}
/** How long nobody has touched this computer. Null where that is not known. */
const untouched = () => new Promise(done => {
  if (process.platform !== 'darwin') return done(null);
  execFile('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-r', '-d', '1'], { timeout: 3000 }, (e, out) => {
    const nanoseconds = e ? null : String(out).match(/"HIDIdleTime" = (\d+)/)?.[1];
    done(nanoseconds ? Number(nanoseconds) / 1e6 : null);
  });
});
/**
 * Whether somebody types here, or did a moment ago: nothing is moved under their hands. The editor itself does not notice
 * what is typed in the box of a chat. Where the computer does not tell either, a window in front counts as used.
 */
async function inUse({ quiet = QUIET_MS, behind = BEHIND_MS } = {}) {
  noteUse();
  if (!vscode.window.state.focused) return Date.now() - usedAt < behind;
  const idleFor = await untouched();
  return idleFor === null || idleFor < quiet;
}

const idle = list => readFile(list, 'utf8').then(text => JSON.parse(text).status === 'idle').catch(() => false);
const plain = text => String(text ?? '').replace(/\s+/g, ' ').trim();
/** Whether a tab bears one of these titles. As Claude Code compares them itself: a long one is cut off with an ellipsis. */
function named(tab, titles) {
  const label = plain(tab.label), start = label.endsWith('…') ? label.slice(0, -1) : null;
  return titles.map(plain).some(title => start ? title.startsWith(start) : label !== '' && title === label);
}
/** What speaks against closing a tab now. Null when nothing does. @param tab the one to close, null for the whole window */
async function obstacle({ list, others, until, patience }, tab) {
  if (Date.now() > until) return 'too-late';
  if (await inUse(patience)) return 'in-use';
  // A chat that no other tab shows may be behind this one in the same tab, and would end with it.
  const shown = tab === null ? [] : allTabs().filter(t => isChat(t) && t !== tab);
  const atStake = others.filter(o => !shown.some(t => named(t, o.titles)));
  if (atStake.some(o => !o.rests)) return 'at-work';
  for (const file of [...(list ? [list] : []), ...atStake.map(o => o.list)]) if (!await idle(file)) return 'at-work';
  return Date.now() > until ? 'too-late' : null;
}
/**
 * For a chat that no tab shows, or not for certain, so most likely in the side bar: the whole window is loaded again, which
 * brings back its chats, files and terminals. Every chat in it has to rest, and nothing may run that would end.
 */
const tabless = new Set();      // looked for once: not shown again and again while something else is at work
function wholeWindow(ask) {
  tabless.add(ask.id);
  return loadAgain(ask);
}
/** RELOAD when the window can be loaded again now, else what speaks against it. */
async function loadAgain(ask) {
  if (ask.othersWork || vscode.debug.activeDebugSession || vscode.tasks.taskExecutions.length) return 'at-work';
  if (vscode.workspace.notebookDocuments.length) return 'notebook';
  const stay = vscode.workspace.getConfiguration('terminal.integrated').get('enablePersistentSessions') !== false;
  if (vscode.window.terminals.some(terminal => !stay || 'pty' in terminal.creationOptions)) return 'terminal';
  const kept = vscode.workspace.getConfiguration('files').get('hotExit') !== 'off';
  if (!kept && vscode.workspace.textDocuments.some(document => document.isDirty)) return 'unsaved';
  return await obstacle(ask, null) ?? RELOAD;
}
/** Opens it in the place where it was. Its tab is gone by now, so this is tried twice. */
async function openAnew(id, column) {
  try {
    await show(id, column);
  } catch {
    await sleep(LOOK_MS);
    await show(id, column);
  }
}

async function reopen(ask) {
  if (tabless.has(ask.id)) return wholeWindow(ask);
  const { id, titles, others } = ask, before = allTabs(), against = await obstacle(ask);
  if (against) return against;
  const editor = vscode.window.activeTextEditor, was = front(), wasAt = place(was);
  await show(id);
  await sleep(SHOWN_MS);
  const tab = front();
  if (!isChat(tab)) return wholeWindow(ask);
  if (!before.includes(tab)) {
    if (allTabs().length <= before.length) return wholeWindow(ask);
    await groups().close(tab);                             // it was in none: the new tab goes again
    return wholeWindow(ask);
  }
  // The tab in front was there already: the chat may be in the side bar, and this another one, even of the same name.
  const stayed = tab === was || place(tab) === wasAt;
  if (stayed && (!named(tab, titles) || others.some(o => named(tab, o.titles)))) return wholeWindow(ask);
  const now = await obstacle(ask, tab);
  if (now) return now;
  if (front() !== tab) return 'in-use';
  const column = tab.group.viewColumn;
  if (!await groups().close(tab)) return 'not-closed';
  await openAnew(id, column);
  if (editor) await vscode.window.showTextDocument(editor.document, editor.viewColumn).then(() => {}, () => {});
  return 'done';
}

const answered = new Set();
let leaving = false;            // the window is about to be loaded again: nothing else is begun in it
/** Every window sees what is asked. The chat is in the one whose process started it. */
async function answer(dir, name) {
  const ask = JSON.parse(await readFile(join(dir, name), 'utf8')), key = `${ask.id} ${ask.n}`;
  if (ask.host !== process.pid || !ID.test(ask.id) || !Array.isArray(ask.others) || answered.has(key) || leaving) return;
  answered.add(key);
  const result = await reopen(ask).catch(() => 'failed');
  leaving = result === RELOAD;
  const file = join(dir, `${ask.id}.answer`);
  await writeFile(`${file}.tmp`, JSON.stringify({ n: ask.n, result: result === RELOAD ? 'done' : result }), { mode: 0o600 });
  await rename(`${file}.tmp`, file);
  if (result === RELOAD) await reload();
}
async function look() {
  const dir = folder();
  if (!dir) return;
  const names = await readdir(dir).catch(() => []);
  for (const name of names.filter(n => n.endsWith('.ask'))) await answer(dir, name).catch(() => {});     // taken back meanwhile
}

const reload = () => vscode.commands.executeCommand('workbench.action.reloadWindow');   // ends this program too
const switching = createSwitch({
  folder: vscode.env?.remoteName ? null : agentPool?.folder,     // one on another computer reads the settings there
  root: vscode.env?.appRoot, RELOAD,
  mayLoad: ask => loadAgain({ ...ask, patience: PATIENT }), hasChatTab: () => allTabs().some(isChat),
});
async function follow() {
  if (leaving) return;
  leaving = await switching.look();
  if (leaving) await reload();
}

let timer = null, stopped = false;
exports.activate = () => {
  const next = () => {
    noteUse();
    if (!stopped) timer = setTimeout(() => look().then(follow).catch(() => {}).finally(next), LOOK_MS);
  };
  next();
};
exports.deactivate = () => {
  stopped = true;
  clearTimeout(timer);
};
