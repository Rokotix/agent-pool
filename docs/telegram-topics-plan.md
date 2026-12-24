# The new look of the Telegram bot
Status: approved by the owner on 2026-12-25 after a trial in the real Telegram. Written by: AGP
## Goal
- Each chat has a topic of its own; what is typed there goes to its agent. No Chats, Exit chat or /quota any more.
- An answer shows what it comes to and what it closes with; the rest is folded under headings.
- What the agent writes is shown while it writes, with a button that stops it.
- One pinned message in the main window holds the quota alone, is kept up to date, and is pinned again when it is not.
- Accept is green, Refuse is red. Pictures sent in a topic reach its agent.
- Where Telegram does not give the bot topics, everything stays as it was in 0.4.0.
## Context
`setMySettings` and `getMe` tell whether topics are on. A message without a known chat takes the topic it is answered in
(`within`, an AsyncLocalStorage in telegram-link.mjs). Pieces of an answer reach the app from route-wrapper.mjs (editor)
and from runner.mjs (background).
## Risks
- A message for the wrong agent: the chat of a topic is looked up by its id, and replies in a topic never leave it.
- /clear walks down message ids, which all topics share: in a topic it removes that topic only, elsewhere it does nothing.
- Rate limits: at most one draft in 300 ms for all chats, and none while Telegram asks to wait. Final answers do not wait for drafts to be allowed.
- A topic the user deleted: made again once, then the main window.
- A refused rich message is sent the old way, in full.
## Test cases
1. Two chats answer: two topics, one each, also when both answer at once. 2. Text and a picture typed in a topic reach that agent only.
3. A reply in a topic, also to an unknown message. 4. A deleted topic. 5. A refused rich message. 6. Drafts: steps, words, stop,
none after the answer, 429. 7. The pinned quota: only edits on change, pinned again, sent again, no buttons. 8. /clear in and out
of a topic. 9. No topics: as before (all older tests). 10. Hostile text cannot become a tag. 11. Very long answers. 12. Old wrapper, old app.
