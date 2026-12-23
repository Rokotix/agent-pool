// Automatic account order: quota that is about to expire unused goes first.
//
// For each window, urgency = share of quota left / share of the window's time left, on a log scale:
// 0 is on pace, 1 is twice the quota the time left calls for. The weekly window decides; the 5-hour one
// adds up to about two points when it is about to reset unused, and never counts against an account: a
// nearly full 5-hour window only means its turn is short. Unknown or unstarted windows are on pace.

const H = 3600_000;
const WEEK = 168 * H, FIVE = 5 * H;
// Head start of an account in use. Moving off it costs running conversations their prompt cache, so
// another account has to be clearly more urgent (~1.4x), not a hair ahead.
export const STICKY = 0.5;

function urgency(used, reset, windowMs, floorMs, now) {
  if (used == null || !reset || reset <= now) return 0;
  const left = Math.max(0.01, 1 - used);
  const time = Math.min(1, Math.max(floorMs, reset - now) / windowMs);
  return Math.log2(left / time);
}

export function score(a, now = Date.now()) {
  const q = a.quota || {};
  const ends = Date.parse(a.endsAt ?? '');
  // Quota left when the subscription ends is lost too.
  const weekEnd = q.d7Reset && ends > now ? Math.min(q.d7Reset, ends) : q.d7Reset;
  return urgency(q.d7, weekEnd, WEEK, 2 * H, now) + 0.5 * Math.max(0, urgency(q.h5, q.h5Reset, FIVE, H / 4, now));
}

/** 0 can serve, 1 out of quota or needs sign-in, 2 metered API key (costs money: after every plan), 3 disabled. */
export function group(a, threshold = 0.98, now = Date.now()) {
  if (a.disabled) return 3;
  if (a.type === 'apikey') return 2;
  const q = a.quota || {};
  const over = (v, reset) => v != null && v >= threshold && !(reset && reset <= now);
  return over(q.h5, q.h5Reset) || over(q.d7, q.d7Reset) || a.live?.status === 'error' ? 1 : 0;
}

/** `list` sorted, most urgent first; equals keep their current order. */
export function autoOrder(list, { threshold = 0.98, now = Date.now() } = {}) {
  return list
    .map(a => ({ a, g: group(a, threshold, now), s: score(a, now) + (a.live?.active ? STICKY : 0) }))
    .sort((x, y) => x.g - y.g || (x.g === 0 ? y.s - x.s : 0))
    .map(r => r.a);
}
