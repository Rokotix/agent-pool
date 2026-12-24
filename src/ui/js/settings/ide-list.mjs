// Settings, Connect: the IDEs on this computer, and pointing them at Agent Pool or back.

import { $, esc } from '../base/dom.mjs';
import { appendTerm, jobState, showOutput, termClear, termCmd, termExit } from '../base/command-output.mjs';
import { state } from '../base/pool-state.mjs';
import { uiConfirm } from '../base/question-dialog.mjs';
import { api } from '../base/server-api.mjs';
import { toast } from '../base/toast.mjs';

let found = null;   // the server's answer: { ides, supported, port, demo }

export function openIdes() {
  $('#ideList').innerHTML = '<div class="rempty">Looking for IDEs…</div>';
  load();
}
async function load() {
  try {
    found = await api('/api/ide');
  } catch (e) {
    $('#ideList').innerHTML = `<div class="rempty err">${esc(e.message)}</div>`;
    return;
  }
  draw();
}

// A connected editor whose sign-in to Claude needs a hand. Connecting again settles both.
const SIGN_IN = {
  missing: { text: 'Not signed in to Claude here, so the chat asks for it', button: 'Skip sign-in' },
  unneeded: { text: 'Signed in to Claude here, but not using it', button: 'Use my sign-in' },
};
function buttons(ide) {
  const off = label => `<button data-ide-off="${ide.id}">${label}</button>`;
  const help = SIGN_IN[ide.signIn];
  if (ide.state === 'connected') {
    return (help ? `<button class="primary" data-ide-on="${ide.id}">${help.button}</button>` : '') + off('Disconnect');
  }
  const connect = `<button class="primary" data-ide-on="${ide.id}" ${found.demo ? 'disabled' : ''}>Connect</button>`;
  return connect + (ide.restorable ? off('Restore') : '');
}
function note(ide) {
  if (ide.error) return `<span class="err">${esc(ide.error)}</span>`;
  const help = SIGN_IN[ide.signIn];
  if (help) return `<span class="warn">${help.text}</span>`;
  if (ide.extension) return `Claude Code ${esc(ide.extension)}`;
  return ide.cli ? 'Connect installs Claude Code' : 'Claude Code not installed';
}
function ideRow(ide) {
  const initials = ide.name.replace(/[^A-Za-z]/g, '').slice(0, 2);
  const tags = (ide.state === 'connected' ? '<span class="tag ok">connected</span>' : '')
    + (ide.running ? '<span class="tag">running</span>' : '');
  return `<div class="iderow" title="${esc(`Now: ${ide.current}`)}">
    <div class="av">${esc(initials)}</div>
    <div><b>${esc(ide.name)} ${tags}</b><small>${note(ide)}</small></div>
    <div class="acts">${buttons(ide)}</div>
  </div>`;
}
function draw() {
  const usable = (state?.accounts || []).some(a => !a.disabled && !a.mirrored);
  $('#ideWarn').innerHTML = found.demo || usable ? ''
    : '<div class="callout warn" style="margin:0 0 10px">Sign in to an account first.</div>';
  const none = `<div class="rempty" title="${esc(`Supported: ${found.supported.join(', ')}`)}">No IDE found</div>`;
  $('#ideList').innerHTML = found.ides.map(ideRow).join('') || none;
}

function report(title, lines, ok) {
  termClear();
  termCmd(title);
  appendTerm($('#term'), `${lines.join('\n')}\n`);
  termExit(ok ? 0 : 'failed');
  jobState(ok ? 'ok' : 'fail', title);
  if (!ok) showOutput();
}
function confirmSwitch(ide) {
  const message = `${ide.name} currently uses: ${ide.current}.\n`
    + `It will use Agent Pool (:${found.port}) instead. Disconnect puts the current setting back.`;
  return uiConfirm({ title: `Switch ${ide.name} to Agent Pool?`, message, ok: 'Switch' });
}
async function change(button, ide, connect) {
  const action = connect ? 'connect' : 'disconnect', label = button.textContent;
  button.disabled = true;
  button.textContent = 'Restoring…';
  if (connect) button.textContent = ide.extension ? 'Connecting…' : 'Installing…';
  try {
    const { log } = await api(`/api/ide/${action}`, { id: ide.id });
    report(`${action} ${ide.name}`, log, true);
    toast(`${ide.name} ${connect ? 'connected' : 'restored'}. Reload its window to apply.`);
  } catch (e) {
    report(`${action} ${ide.name}`, [e.message], false);
  }
  button.textContent = label;
  button.disabled = false;
  load();
}
$('#ideList').onclick = async e => {
  const b = e.target.closest('[data-ide-on], [data-ide-off]');
  if (!b) return;
  const connect = 'ideOn' in b.dataset, ide = found.ides.find(x => x.id === (b.dataset.ideOn || b.dataset.ideOff));
  if (connect && ide.state === 'other' && !(await confirmSwitch(ide))) return;
  change(b, ide, connect);
};
