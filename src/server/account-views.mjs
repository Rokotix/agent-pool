// The accounts of the engine's config and their quota, as the page shows them. No tokens leave here.

import { attempt } from './engine.mjs';
import { readConfig, savedQuota } from './pool-config.mjs';

function maskUrl(u) {
  if (typeof u !== 'string') return u ?? null;
  return u.replace(/\/\/([^:@/]+):([^@/]+)@/, '//$1:***@');
}

function tierOf(a) {
  if (a.hasClaudeMax) return 'Max';
  if (a.hasClaudePro) return 'Pro';
  if (a.longLived) return 'long-lived';
  if (a.organizationType === 'claude_team') return 'Team';
  if (a.organizationType === 'claude_enterprise') return 'Enterprise';
  return a.type === 'apikey' ? 'API key' : null;
}

// Quota fractions (0..1) and reset times (epoch ms) for one account, from a live
// status row or a saved state entry; both carry the same `quota` object.
function quotaView(q) {
  if (!q || typeof q !== 'object') return null;
  const ms = v => (v == null ? null : Number(v) < 1e12 ? Number(v) * 1000 : Number(v));
  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const out = {
    h5: num(q.unified5h), h5Reset: ms(q.unified5hReset), h5At: ms(q.unified5hSeenAt),
    d7: num(q.unified7d), d7Reset: ms(q.unified7dReset), d7At: ms(q.unified7dSeenAt),
    sonnet: num(q.unified7dSonnet), sonnetReset: ms(q.unified7dSonnetReset), sonnetAt: ms(q.unified7dSonnetSeenAt),
    fable: num(q.unified7dFable), fableReset: ms(q.unified7dFableReset), fableAt: ms(q.unified7dFableSeenAt),
    seenAt: ms(q.unified7dSeenAt ?? q.unified5hSeenAt ?? q.unifiedStatusSeenAt),
  };
  return Object.values(out).some(v => v != null) ? out : null;
}

/** Names of the accounts in use, one per provider. */
export const currentNames = status =>
  [...new Set([status?.currentAccount, ...Object.values(status?.currentAccounts || {})].filter(Boolean))];

/** The providers whose requests are stopped by the user's stop rule. */
export const stoppedProviders = status =>
  Object.entries(status?.stopped || {}).filter(([, v]) => v).map(([provider, v]) => ({ provider, ...v }));

function accountRow(a, index, providerOf) {
  return {
    index,
    id: a.id ?? null,
    name: a.name,
    email: a.email ?? null,
    type: a.type ?? null,
    provider: attempt(() => providerOf(a), a.provider ?? null),
    tier: tierOf(a),
    mirrored: a.source === 'agent-pool-mirror' && !a.accessToken && !a.apiKey,
    priority: a.priority ?? 0,
    disabled: !!a.disabled,
    cordoned: !!a.cordoned,
    endsAt: a.endsAt ?? null,
    routing: maskUrl(a.routing),
  };
}

function liveView(row, active, recentModelLabels) {
  const u = row.usage || {};
  return {
    active,
    status: row.status ?? null,
    unavailable: row.unavailable ?? null,
    error: row.errorReason?.detail ?? (row.notRenewed ? `Its sign-in has expired and could not be renewed: ${row.notRenewed}.` : null),
    sessions: row.sessions ?? 0,
    requests: u.totalRequests ?? 0,
    tokens: (u.totalInputTokens || 0) + (u.totalOutputTokens || 0) + (u.totalCacheReadTokens || 0) + (u.totalCacheCreationTokens || 0),
    lastUsed: u.lastUsed ?? null,
    rateLimitedUntil: row.rateLimitedUntil ?? null,
    recentModels: attempt(() => recentModelLabels(u, Date.now()), []),
  };
}

/** @param engine from loadEngine() */
export function createAccountViews({ providerOf, recentModelLabels, servingRows }) {
  /** Shown top to bottom in rotation order: lower priority first, config order among equals. */
  async function accounts() {
    const list = ((await readConfig())?.accounts || []).map((a, i) => accountRow(a, i, providerOf));
    return list.sort((x, y) => x.priority - y.priority || x.index - y.index);
  }

  return {
    /** The accounts with what the proxy says about them, or the quota it last saved. */
    async withLive(status) {
      const list = await accounts(), rows = status?.accounts || [];
      const saved = rows.length ? [] : await savedQuota();
      // One account in use per provider: Claude and Codex requests run side by side.
      const inUse = new Set(currentNames(status));
      return list.map(a => {
        const row = rows.find(r => r.name === a.name);
        const st = row ? null : saved.find(e => a.id && e.id === a.id) ?? saved.find(e => e.name === a.name);
        return {
          ...a,
          live: row ? liveView(row, inUse.has(a.name), recentModelLabels) : null,
          quota: quotaView(row?.quota ?? st?.quota),
          quotaSource: row ? 'live' : st?.quota ? 'saved' : null,
        };
      });
    },
    /** Which account serves which model right now. */
    serving: status => (status ? servingRows(status) : []).map(r => ({
      label: r.label, side: r.side, movedFrom: r.movedFrom,
      accounts: r.accounts.map(x => ({ name: x.name, at: x.at, moved: !!x.from })),
    })),
  };
}
