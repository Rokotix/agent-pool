// Settings, Rotation: the form, and the commands that make its changes.

import { $ } from '../base/dom.mjs';
import { state } from '../base/pool-state.mjs';
import { uiConfirm } from '../base/question-dialog.mjs';
import { fillStop } from './stop-accounts.mjs';

const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
let before = null;   // the form as it was opened

function drawDependent() {
  const probe = $('#probeOn').checked, warm = $('#warmMode').value, byClock = warm === 'reset' || warm === 'rolling';
  $('#distScoring').hidden = $('#dist').value !== 'adaptive';
  $('#probe').disabled = !probe;
  $('#probe').closest('.unit').classList.toggle('off', !probe);
  $('#warmGrp').hidden = warm !== 'interval';
  $('#warmTimeGrp').hidden = !byClock;
  $('#warmTz').hidden = !byClock;
}
function read() {
  const text = id => $(id).value.trim();
  return {
    threshold: text('#thr'),
    distribute: $('#dist').value,
    scoring: $('#distScoring').value,
    expiry: $('#expiry').checked,
    probe: $('#probeOn').checked ? (text('#probe') || '300') : '0',
    warmMode: $('#warmMode').value,
    warm: text('#warm'),
    warmTime: text('#warmTime'),
    warmTz: text('#warmTz') || TIME_ZONE,
  };
}
function warmMode({ warmup, warmupSchedule }) {
  if (warmupSchedule) return warmupSchedule.mode || 'reset';
  return warmup > 0 ? 'interval' : 'off';
}
export function fillRotation() {
  const now = state?.settings || {}, schedule = now.warmupSchedule;
  $('#thr').value = now.threshold ?? 98;
  $('#dist').value = now.distribute || 'off';
  $('#distScoring').value = now.scoring || 'burndown';
  $('#expiry').checked = !!now.expiry;
  $('#probeOn').checked = now.probe > 0;
  $('#probe').value = now.probe > 0 ? now.probe : 300;
  $('#warmMode').value = warmMode(now);
  $('#warm').value = now.warmup > 0 ? now.warmup : '';
  $('#warmTime').value = schedule?.resetTime || '';
  $('#warmTz').value = schedule?.timezone || '';
  $('#warmTz').placeholder = TIME_ZONE;
  drawDependent();
  before = read();
  fillStop(now.stop);
}

function warmCommand(now) {
  if (now.warmMode === 'off') return ['warmup', 'off'];
  if (now.warmMode === 'interval') {
    if (!(Number(now.warm) > 0)) throw new Error('Enter the keep-warm interval in seconds');
    return ['warmup', now.warm];
  }
  if (!/^\d{1,2}:\d{2}$/.test(now.warmTime)) throw new Error('Warm-up time must be HH:MM');
  return ['warmup', now.warmMode, now.warmTime, '--timezone', now.warmTz];
}
function distributeCommand(now) {
  return now.distribute === 'adaptive' ? ['distribute', 'adaptive', '--scoring', now.scoring] : ['distribute', now.distribute];
}
const KEEP_WARM = {
  title: 'Turn on keep-warm?',
  message: 'Keep-warm sends small requests on a schedule to keep the quota window open. These requests spend quota.',
  ok: 'Turn on',
};
// One command for each thing that changed. Throws with what to correct.
export async function rotationCommands() {
  const now = read(), commands = [], changed = key => now[key] !== before[key];
  if (changed('threshold')) {
    const n = Number(now.threshold);
    if (!(n >= 1 && n <= 100)) throw new Error('Threshold must be between 1 and 100');
    commands.push(['threshold', now.threshold]);
  }
  if (changed('distribute') || (now.distribute === 'adaptive' && changed('scoring'))) commands.push(distributeCommand(now));
  if (changed('expiry')) commands.push(['expiry', now.expiry ? 'on' : 'off']);
  if (changed('probe')) {
    if (now.probe !== '0' && !(Number(now.probe) > 0)) throw new Error('Invalid quota refresh interval');
    commands.push(['probe', now.probe === '0' ? 'off' : now.probe]);
  }
  if (!['warmMode', 'warm', 'warmTime', 'warmTz'].some(changed)) return commands;
  commands.push(warmCommand(now));
  const turnedOn = now.warmMode !== 'off' && before.warmMode === 'off';
  if (turnedOn && !(await uiConfirm(KEEP_WARM))) throw new Error('Keep-warm not turned on');
  return commands;
}

for (const id of ['#dist', '#probeOn', '#warmMode']) $(id).addEventListener('change', drawDependent);
