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
  message: 'Each Claude account whose 5-hour window is not running gets a short message to Claude Haiku. That uses a '
    + 'little of its quota, once per window at most. It does not add weekly quota.',
  ok: 'Turn on',
};
let before = null;             // what was set when the page was opened

function read() {
  const mode = $('#warmOn').checked ? $('#warmMode').value : 'off', byClock = mode === 'reset' || mode === 'rolling';
  return { mode, time: byClock ? $('#warmTime').value.trim() : '', zone: byClock ? $('#warmTz').value.trim() || TIME_ZONE : '' };
}

/** Why no window is started for an account for now. */
function heldBack(a) {
  const { d7, d7Reset } = a.quota || {}, out = d7 != null && d7 * 100 >= (state.settings.threshold ?? 98);
  if (a.disabled) return 'Account is off';
  if (a.live?.status === 'error') return 'Needs to sign in again';
  if (a.cordoned) return 'Takes no new chats';
  if (out && !(d7Reset <= Date.now())) return `Weekly quota used up${d7Reset ? `, ${fmtIn(d7Reset)}` : ''}`;
  return a.live?.status === 'throttled' ? 'Waits: the account is rate-limited' : null;
}
/** What is to be said about one account. */
function wordsFor(a, warm) {
  const reset = a.quota?.h5Reset, held = heldBack(a);
  if (!a.disabled && reset > Date.now()) return { text: `Running, ${fmtIn(reset)}` };
  if (held) return { text: held };
  if (warm?.status === 'running') return { text: 'Starting now' };
  if (warm?.status === 'ok' && !reset) return { text: 'Started' };       // it does not say when it resets
  if (warm?.status !== 'error') return { text: 'Not started yet' };
  if (/ENOENT/.test(warm.error || '')) return { bad: true, text: 'Claude Code was not found on this computer' };
  const code = warm.error?.match(/^claude exited (\d+)$/)?.[1];
  return { bad: true, text: `Not started yet, another try follows: ${code ? `Claude Code ended with error ${code}` : warm.error}` };
}
function row(a, warm) {
  const { text, bad } = wordsFor(a, warm);
  const name = `<span class="nm" title="${esc(a.name)}">${esc(a.name)}</span>`;
  return `<div class="early${bad ? ' bad' : ''}">${name}<span>${esc(text)}</span></div>`;
}
/** The accounts it is for, once it is on. Drawn again with every overview. */
export function drawEarly() {
  const { warmup, warmupSchedule } = state?.settings || {}, on = warmup > 0 || !!warmupSchedule, { warm } = state || {};
  $('#warmList').hidden = !on || !$('#warmOn').checked;
  if (!on) return;
  const known = new Map((warm?.accounts || []).filter(w => w.status !== 'not-applicable').map(w => [w.id || w.name, w]));
  const of = a => known.get(a.id) || known.get(a.name);
  const list = (state.accounts || []).filter(a => a.provider === 'anthropic' && a.type === 'oauth' && (!warm || of(a)));
  const next = warm?.nextRunAt ? `<p class="shint">Next look at ${hhmm(warm.nextRunAt)}.</p>` : '';
  const rows = list.map(a => row(a, of(a))).join('');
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
