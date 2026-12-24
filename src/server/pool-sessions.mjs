// The agent sessions the proxy of this pool knows.

import { readConfig } from './pool-config.mjs';
import { askIfUp } from './proxy-status.mjs';

/** None as well when the proxy does not answer. */
export async function poolSessions() {
  return (await askIfUp(await readConfig(), '/teamclaude/chats'))?.sessions || [];
}
/** Rejects when the proxy does not answer: for whoever must not take that for "nobody is at work". */
export async function poolSessionsForSure() {
  const answer = await askIfUp(await readConfig(), '/teamclaude/chats');
  if (!Array.isArray(answer?.sessions)) throw new Error('The proxy did not say which sessions there are.');
  return answer.sessions;
}
