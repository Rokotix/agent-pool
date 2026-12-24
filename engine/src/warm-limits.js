// Agent Pool: which accounts keep-warm leaves alone beyond its own rules, so that it never spends more than one message
// per account and window.
const WINDOW_MS = 5 * 60 * 60 * 1000 - 60_000;   // a minute less, for a schedule that comes round every 5 hours

/** What tells two accounts apart that share a name or a person. @param {Record<string, any>} account */
export const keyOf = account => account.id || account.name;

/** @type {WeakMap<object, number>} */
const sent = new WeakMap();
/** Notes that a warm-up of this account succeeded. @param {object} account @param {number} now */
export const noteWarmed = (account, now) => { sent.set(account, now); };

/**
 * Why the account gets no warm-up now, or null.
 * @param {Record<string, any>} account
 * @param {number} now
 * @param {number} threshold  the weekly use, 0 to 1, from which rotation does not take the account any more
 * @returns {string|null}
 */
export function heldBack(account, now, threshold) {
  const { unified7d: used, unified7dReset: weekEnds, unified5hReset: ended } = account.quota || {};
  if (used != null && used >= threshold && !(weekEnds && now >= weekEnds)) return 'weekly quota used up';
  // Not every account says when its window ends. Without that nothing else would keep it from a message on every look.
  const at = sent.get(account);
  if (at !== undefined && now - at < WINDOW_MS && !(ended > at && ended <= now)) return 'started less than 5 hours ago';
  return null;
}
