// Agent Pool addition (not in upstream teamclaude): stop serving once chosen accounts are out of
// quota, instead of rotating on to the accounts the user did not choose.
//
// config.stopWhenOut = { mode: 'all' | 'any', accounts: [account id, ...] }
//   all: stop when none of the listed accounts has quota left      any: stop when one of them is out
//
// Asked per provider: a Claude request could never use a Codex login, so a spent Claude account says
// nothing about Codex requests. It is asked on every attempt, so the request that spends the last of
// the quota stops too, rather than failing over. Serving resumes by itself when the windows reset.

import { canServeProvider, DEFAULT_PROVIDER } from './provider.js';

/** @param {any} raw @returns {{ mode: 'all'|'any', accounts: string[] }|null} */
export function resolveStopRule(raw) {
  const accounts = Array.isArray(raw?.accounts) ? raw.accounts.filter((/** @type {unknown} */ x) => typeof x === 'string' && x) : [];
  return accounts.length ? { mode: raw.mode === 'any' ? 'any' : 'all', accounts } : null;
}

/**
 * Whether `account` is out of quota for `model`, and when it is back (epoch ms, null when unknown).
 * The quota readings are asked directly: a rate-limit hold hides them in unavailableReason, and a
 * short hold with quota left is not "out".
 * @param {Record<string, any>} manager @param {Record<string, any>} account @param {string|null} model
 * @returns {{ until: number|null }|null}
 */
function outOfQuota(manager, account, model) {
  const cap = manager.capExceeded(account, model);
  const near = manager._nearQuotaBucket(account, model);
  if (!cap && !near && account.status !== 'exhausted' && account.quota.unifiedStatus !== 'rejected') return null;
  const q = account.quota, now = Date.now();
  // Back once every window that is over has reset.
  const weekly = manager._weeklyBucketFor(model);
  const resets = [...new Set(['unified5h', 'unified7d', weekly])]
    .filter(k => typeof q[k] === 'number' && q[k] >= Math.min(manager.thresholdFor(k, account), manager.capFor(k, account) ?? 1))
    .map(k => q[`${k}Reset`]).filter(t => Number.isFinite(t) && t > now);
  return { until: resets.length ? Math.max(...resets) : null };
}

/**
 * Why the pool is stopped for `provider`, or null while it serves.
 * @param {Record<string, any>} manager @param {string} [provider] @param {string|null} [model]
 * `signIn`: none of them is out of quota, they all need a new sign-in.
 * @returns {{ accounts: string[], until: number|null, mode: 'all'|'any', signIn?: true }|null}
 */
export function stopVerdict(manager, provider = DEFAULT_PROVIDER, model = null) {
  const rule = resolveStopRule(manager.stopWhenOut);
  if (!rule) return null;
  // A disabled account cannot run out, so it is not waited for.
  const listed = manager.accounts.filter((/** @type {Record<string, any>} */ a) =>
    !a.disabled && rule.accounts.includes(a.id) && canServeProvider(a, provider));
  const out = listed.map((/** @type {Record<string, any>} */ a) => ({ a, o: outOfQuota(manager, a, model) })).filter((/** @type {any} */ x) => x.o);
  if (!out.length) {
    const signIn = rule.mode === 'all' && listed.length > 0 && listed.every((/** @type {Record<string, any>} */ a) => a.status === 'error');
    return signIn ? { accounts: listed.map((/** @type {Record<string, any>} */ a) => a.name), mode: rule.mode, until: null, signIn } : null;
  }
  // An account that needs a new sign-in has nothing left to give either.
  if (rule.mode === 'all' && !listed.every((/** @type {Record<string, any>} */ a) => a.status === 'error' || out.some((/** @type {any} */ x) => x.a === a))) return null;
  const until = out.map((/** @type {any} */ x) => x.o.until);
  const known = until.filter((/** @type {number|null} */ t) => t != null);
  return {
    accounts: out.map((/** @type {any} */ x) => x.a.name),
    mode: rule.mode,
    // 'all' resumes with the first account back, 'any' only once every one is.
    until: rule.mode === 'all' ? (known.length ? Math.min(...known) : null)
      : known.length === until.length ? Math.max(...known) : null,
  };
}

/** The 429 body and retry-after for a stopped pool. @param {NonNullable<ReturnType<typeof stopVerdict>>} v */
export function stopResponse(v) {
  const retryAfter = v.until ? Math.min(3600, Math.max(5, Math.ceil((v.until - Date.now()) / 1000))) : 300;
  const names = v.accounts.map(n => `"${n}"`).join(', ');
  const back = v.until ? ` Quota resets at ${new Date(v.until).toISOString()}.` : '';
  const many = v.accounts.length > 1;
  const why = v.signIn ? `${many ? 'need' : 'needs'} a new sign-in` : `${many ? 'are' : 'is'} out of quota`;
  return {
    retryAfter,
    body: { type: 'error', error: { type: 'rate_limit_error',
      message: `Agent Pool stopped: ${names} ${why}, and the pool is set to stop then.${back} Change this in Settings → Rotation → Stop when out of quota.` } },
  };
}
