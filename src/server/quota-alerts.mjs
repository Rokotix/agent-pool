// Turns proxy statuses into the few quota events worth a message: nearly out, out, reset, and the pool
// stopping or going on. The first status after a gap only sets the baseline, so starting the app does
// not repeat what was already so.

const NEAR = 0.9, BACK = 0.8;
const WINDOWS = [['h5', '5-hour'], ['d7', 'Weekly']];

/** Past its reset a window is empty, whatever was last measured. */
export const hasReset = (due, now = Date.now()) => !!due && due <= now;
/** A share as a whole percent, rounded down. The inner rounding undoes that 0.29 * 100 is 28.999… */
export const percent = share => Math.floor(Math.round(share * 1000) / 10);

export function createQuotaAlerts() {
  let prev = null;   // "account|window" -> ok | near | out
  const resets = new Map();   // the same key -> when that window resets

  /** @param accounts the page's account rows, or null while the proxy is off. Returns lines to send. */
  return function check(accounts, { threshold = 0.98, stopped = [] } = {}) {
    if (!accounts) { prev = null; return []; }
    const next = new Map(), lines = [];
    const at = ms => ms > Date.now() ? ` Resets ${new Date(ms).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}.` : '';
    for (const a of accounts) {
      if (a.disabled || a.type === 'apikey') continue;
      for (const [k, name] of WINDOWS) {
        const key = `${a.name}|${k}`, v = a.quota?.[k], was = prev?.get(key);
        const due = a.quota?.[`${k}Reset`] ?? resets.get(key);
        if (due) resets.set(key, due);
        // Not measured yet says nothing new.
        let now = hasReset(due) ? 'ok' : v == null ? was ?? 'ok' : v >= threshold ? 'out' : v >= NEAR ? 'near' : 'ok';
        // Hovering around 90% is one event, not several.
        if (now === 'ok' && was === 'near' && v != null && v >= BACK) now = 'near';
        next.set(key, now);
        if (!was || was === now) continue;
        if (now === 'out') lines.push(`**${a.name}**: ${name} quota is used up (${percent(v)}%).${at(a.quota[`${k}Reset`])}`);
        else if (now === 'near' && was === 'ok') lines.push(`**${a.name}**: ${name} quota is at ${percent(v)}%.${at(a.quota[`${k}Reset`])}`);
        else if (now === 'ok') lines.push(`**${a.name}**: ${name} quota has reset.`);
      }
    }
    for (const p of ['anthropic', 'codex']) {
      const key = `stopped|${p}`, name = p === 'codex' ? 'Codex' : 'Claude', s = stopped.find(x => x.provider === p);
      next.set(key, s ? 'out' : 'ok');
      const was = prev?.get(key);
      if (was && was !== next.get(key)) lines.push(s ? `${name} requests are stopped. Out of quota: ${s.accounts.join(', ')}.${at(s.until)}` : `${name} requests are served again.`);
    }
    prev = next;
    return lines;
  };
}
