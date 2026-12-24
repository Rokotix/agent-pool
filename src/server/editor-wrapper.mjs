// The wrapper setting of one editor: the program its Claude Code extension starts Claude Code through.

import { rm } from 'node:fs/promises';
import { atomicWrite, backup, describe, readSettings, writeTarget } from './editor-settings.mjs';
import { parseValue, scan, setMember } from './jsonc.mjs';

const WRAPPER = 'claudeCode.claudeProcessWrapper';

/** Why the wrapper of one editor could not be changed, without the paths and file contents system errors carry. */
export function wrapFailure(ide, e) {
  if (e.plain) return e.message;
  const why = e.code ? `could not be changed (${e.code}).` : 'is not valid, so it was not changed.';
  return `${ide.name}: settings.json ${why}`;
}

/**
 * Sets or removes ours in one editor. True when a wrapper of the user's own is where ours should be.
 * @param connected whether Agent Pool connected it: only then does a file that cannot be read matter here
 */
export async function wrapOne({ ide, dataDir, port, program, ours, connected }) {
  let cur;
  try {
    cur = await readSettings(ide);
  } catch (e) {
    if (program && connected) throw e;        // its messages would not get in, and the user has to know
    return false;
  }
  if (!cur.text.trim()) return false;
  const m = scan(cur.text).members.findLast(x => x.key === WRAPPER);
  const now = m ? parseValue(cur.text.slice(m.valueStart, m.valueEnd)) : null;
  const want = program && describe(cur.entries, port).state === 'connected' ? program : null;
  if (now && now !== ours) return !!want;
  if ((now || null) === want) return false;
  const text = setMember(cur.text, want, WRAPPER);
  parseValue(text);
  await writeTarget(ide);                     // refused before a copy is made
  const copy = await backup(dataDir, ide, cur.text);
  try {
    await atomicWrite(ide, text);
  } catch (e) {
    await rm(copy, { force: true });          // nothing was changed, and every new try would leave another one
    throw e;
  }
  return false;
}
