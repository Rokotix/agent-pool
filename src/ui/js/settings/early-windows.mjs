// Settings, Rotation: "Start 5-hour windows early". A window starts counting with the first message of an account, so
// one that is started before it is needed resets sooner. The engine calls this keep-warm.

import { $, esc } from '../base/dom.mjs';
import { state } from '../base/pool-state.mjs';
import { uiConfirm } from '../base/question-dialog.mjs';
import { fmtIn, hhmm } from '../base/text-format.mjs';

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const LOOK_EVERY = '600';      // seconds between two looks for accounts whose window is not running
const CONFIRM = {
  title: 'Start 5-hour windows early?',
  message: 'Each Claude account whose 5-hour window is not running gets a very short message to Claude Haiku. That uses a '
    + 'little of its quota, about once every 5 hours. It does not add weekly quota.',
  ok: 'Turn on',
};
let before = null;             // what was set when the page was opened

function read() {
  const mode = $('#warmOn').checked ? $('#warmMode').value : 'off', byClock = mode === 'reset' || mode === 'rolling';
  return { mode, time: byClock ? $('#warmTime').value.trim() : '', zone: byClock ? $('#warmTz').value.trim() || TIME_ZONE : '' };
}

/** What is to be said about one account. */
function wordsFor(a, warm) {
  const reset = a.quota?.h5Reset;
  if (a.disabled) return { text: 'Account is off' };
  if (reset > Date.now()) return { text: `Running, ${fmtIn(reset)}` };
  if (warm?.status === 'running') return { text: 'Starting now' };
  if (warm?.status !== 'error') return { text: 'Not started yet' };
  const missing = /ENOENT/.test(warm.error || '');
  return { bad: true, text: `Could not be started: ${missing ? 'Claude Code was not found on this computer' : warm.error}` };
}
function row(a, warm) {
  const { text, bad } = wordsFor(a, warm);
  return `<div class="early${bad ? ' bad' : ''}"><span class="nm" title="${esc(a.name)}">${esc(a.name)}</span><span>${esc(text)}</span></div>`;
}
/** The accounts it is for, once it is on. Drawn again with every overview. */
export function drawEarly() {
  const { warmup, warmupSchedule } = state?.settings || {}, on = warmup > 0 || !!warmupSchedule, { warm } = state || {};
  $('#warmList').hidden = !on || !$('#warmOn').checked;
  if (!on) return;
  const known = new Map((warm?.accounts || []).filter(w => w.status !== 'not-applicable').map(w => [w.name, w]));
  const list = (state.accounts || []).filter(a => a.provider === 'anthropic' && a.type === 'oauth' && (!warm || known.has(a.name)));
  const next = warm?.nextRunAt ? `<p class="shint">Next look at ${hhmm(warm.nextRunAt)}.</p>` : '';
  const rows = list.map(a => row(a, known.get(a.name))).join('');
  $('#warmList').innerHTML = state.up ? (rows || '<div class="rempty">No Claude accounts yet</div>') + next
    : '<div class="rempty">The proxy is off, so no window is started.</div>';
}

function drawChoice() {
  const { mode } = read(), byClock = mode === 'reset' || mode === 'rolling';
  $('#warmMode').hidden = mode === 'off';
  $('#warmTimeGrp').hidden = !byClock;
  $('#warmTz').hidden = !byClock;
  drawEarly();
}
/** @param now the engine's settings */
export function fillEarly({ warmup, warmupSchedule: schedule }) {
  $('#warmOn').checked = warmup > 0 || !!schedule;
  $('#warmMode').value = schedule ? schedule.mode || 'reset' : 'interval';
  $('#warmTime').value = schedule?.resetTime || '';
  $('#warmTz').value = schedule?.timezone || '';
  $('#warmTz').placeholder = TIME_ZONE;
  drawChoice();
  before = read();
}

function commandFor({ mode, time, zone }) {
  if (mode === 'off') return ['warmup', 'off'];
  if (mode === 'interval') return ['warmup', LOOK_EVERY];
  if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('The time to reset at must be HH:MM');
  return ['warmup', mode, time, '--timezone', zone];
}
/** The command that makes the change, if there is one. Throws with what to correct. */
export async function earlyCommands() {
  const now = read();
  if (Object.keys(now).every(key => now[key] === before[key])) return [];
  const command = commandFor(now);
  if (before.mode === 'off' && !(await uiConfirm(CONFIRM))) throw new Error('5-hour windows are not started early');
  return [command];
}

for (const id of ['#warmOn', '#warmMode']) $(id).addEventListener('change', drawChoice);
