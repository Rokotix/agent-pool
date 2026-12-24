// What the tab of a Claude Code chat can be called now in an editor, read from the chat's transcript.

import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

const NAMES = /"type":"(custom-title|ai-title|last-prompt)"/, LONGEST = 100_000;

/** Its title: the user's own, else the last one it was given. Without one a tab shows what was asked, first or last. */
export async function titlesOf(transcript) {
  let own = null, given = null, first = null, last = null;
  try {
    for await (const line of createInterface({ input: createReadStream(transcript), crlfDelay: Infinity })) {
      if (line.length > LONGEST || !NAMES.test(line)) continue;       // most lines are large results of tools
      const about = parsed(line);
      own = text(about.customTitle) ?? own;
      given = text(about.aiTitle) ?? given;
      last = text(about.lastPrompt) ?? last;
      first ??= last;
    }
  } catch { return []; }
  const title = own ?? given;
  return title ? [title] : [...new Set([first, last])].filter(Boolean);
}
const text = value => typeof value === 'string' && value.trim() ? value : null;
function parsed(line) {
  try { return JSON.parse(line) || {}; } catch { return {}; }
}
