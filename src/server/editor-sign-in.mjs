// Whether an editor's Claude Code is signed in, and the placeholder that stands in when it is not.
//
// The extension shows its login page, and Claude Code sends nothing, until they know a sign-in. The accounts are in the
// pool, so a made-up token is enough: the proxy asks no key of this computer and puts an account's token in its place.
// It would also hide a real sign-in, and with it the claude.ai features, so it is used only where there is none.

import { execFile } from 'node:child_process';

const PLACEHOLDER = { name: 'ANTHROPIC_AUTH_TOKEN', value: 'agent-pool' };
const FIRST_WITH_STATUS = [2, 1, 41];   // an older one would take "auth status" for a prompt
const LIMIT = 10_000;
// The list is the user's: anything can be in it.
const isPlaceholder = e => e?.name === PLACEHOLDER.name && e.value === PLACEHOLDER.value;

export const withoutPlaceholder = entries => entries.filter(e => !isPlaceholder(e));

function canTell(version) {
  const parts = version.split('.').map(Number);
  for (const [i, least] of FIRST_WITH_STATUS.entries()) {
    if (parts[i] !== least) return parts[i] > least;
  }
  return true;
}

/** The editor's variables on top of ours, without the credentials the app itself may have been started with. */
function environment(entries) {
  const own = Object.entries(process.env)
    .filter(([name]) => name === 'CLAUDE_CONFIG_DIR' || !/^(ANTHROPIC_|CLAUDE)/.test(name));
  const theirs = withoutPlaceholder(entries).filter(e => typeof e?.name === 'string').map(e => [e.name, String(e.value ?? '')]);
  return Object.fromEntries([...own, ...theirs]);
}

/**
 * Asks the extension's own Claude Code; the placeholder does not count.
 * @param extension what findExtension() gave
 * @returns true, false, or null when it cannot tell
 */
export function signedIn(extension, entries) {
  if (!extension?.program || !canTell(extension.version)) return Promise.resolve(null);
  return new Promise(res => {
    const options = { env: environment(entries), timeout: LIMIT, killSignal: 'SIGKILL', windowsHide: true };
    // Signed out also ends with a failure code, so only what it printed counts.
    const child = execFile(extension.program, ['auth', 'status'], options, (_error, out) => {
      try {
        const { loggedIn } = JSON.parse(out);
        res(typeof loggedIn === 'boolean' ? loggedIn : null);
      } catch {
        res(null);
      }
    });
    child.stdin?.end();
  });
}

/** The variables with the placeholder where it is needed. `known`: what signedIn() gave; null changes nothing. */
export function settleSignIn(known, entries) {
  if (known === null) return entries;
  const rest = withoutPlaceholder(entries);
  return known ? rest : [...rest, PLACEHOLDER];
}

/** For the list: 'ok', 'missing', 'placeholder' (stands in), 'unneeded' (hides a real sign-in), or null: unknown. */
export async function signInState(extension, entries) {
  const known = await signedIn(extension, entries);
  if (known === null) return null;
  const placed = entries.some(isPlaceholder);
  if (known) return placed ? 'unneeded' : 'ok';
  return placed ? 'placeholder' : 'missing';
}

/** What connecting did about it, for its log; null when nothing. */
export function signInNote(before, after) {
  const was = before.some(isPlaceholder), is = after.some(isPlaceholder);
  if (is) return 'Not signed in to Claude on this computer: a placeholder token lets the chat open. The proxy uses your accounts.';
  return was ? 'Signed in to Claude on this computer: removed the placeholder token.' : null;
}
