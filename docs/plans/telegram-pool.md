# The pool from Telegram

Status: done, awaiting review. Written by: AGP.

## Goal

Slash commands in the bot for what the app's own window does: `/pool`, `/accounts`, `/proxy`, `/settings`.
The quota commands and `/clear` belong to other sessions.

Done means:

1. Each command shows the state as it is now, in one message that is edited while tapping about.
2. Changing anything needs "Send messages to agents". Reading does not. When off, the message says where it is.
3. A change goes through the same function as the window's endpoint, and is reported as read back afterwards.
4. Old buttons, double taps, taps from while the app was off, and strangers can do no harm.
5. No tokens, keys, account ids, paths or addresses in any message. No emoji and no code formatting.
6. It works with 30 accounts and long names, within Telegram's limits.

## Context

- The bot runs in the server process. The proxy is its child, so stopping the proxy leaves the bot running, and
  it can start the proxy again. Keep awake ends with the proxy though, so the computer may then fall asleep.
- The window changes accounts and most settings with engine commands (`checkArgs`, then a run), and order, stop
  rule, auto order and keep awake through endpoints whose checks stood inside the request handler.
- The engine finds an account by name, for `switch` without looking at capitals. Two accounts can share a name.
- `callback_query` carries no time. Telegram refuses the answer to an old one ("query is too old").

## Design

- `src/server/pool-actions.mjs`: what the endpoints do, as functions. The endpoints and Telegram both call them.
- `src/server/telegram-pool-views.mjs`: state in, text and buttons out. No side effects.
- `src/server/telegram-pool.mjs`: commands, taps, checks, reading back.
- `telegram.mjs` hands over the four commands and all taps that begin with `pool:`.

Buttons carry the value to set, such as `pool:off:<key>` or `pool:place:<key>:3`. The key is a hash of the account's id.
The button that stops the proxy carries when that proxy was started. Values are checked against the choices offered.
The accounts for the stop rule are ticked first and saved with one button, as in the window, since a rule on half
of them could stop the pool at once. Ticks are kept in memory for each message and are lost with a restart.

Work waits in one line of its own, so that a slow start of the proxy does not hold up the bot.

## Risks

| Risk | Prevented by |
| --- | --- |
| A tap hits another account after a reorder or removal | Key from the id; refused when two accounts share the name |
| A tap from while the app was off acts now | The tap is answered first. If Telegram refuses that, nothing is done |
| The right is taken away between tap and action | Option and linked chat are checked again right before acting |
| Two order changes interleave | The list is read inside the same queue as the window's |
| The user is cut off by stopping the proxy | Asked again, with active sessions and what sleep means |
| A forged button value | Only the values offered are taken; `checkArgs` still runs |
| Secrets in an error | One line, without addresses; one with a file or a system code becomes a fixed sentence |
| Telegram fails halfway, so what was done looks not done | Retried, else a new message; the progress line may fail |
| The engine takes a like name for an account it has not loaded | Refused unless the running proxy lists the account |
| Stored, but the running proxy did not reload | Read from its answer, and said |

## Test cases

1. The four commands are in the menu, show the state, and never reach an agent; a path like `/settings/x` is no command.
2. Control off: reading works, no button changes anything, an old one does nothing and says where to turn it on.
3. Another chat's tap and command do nothing. A command older than five minutes does nothing, nor does a late tap.
4. Use, turn off and on, no new conversations: stored in the config, and said in the message.
5. Move to a place, twice the same tap, after a reorder in between; refused while auto order is on.
6. An account removed in between; two accounts with the same name.
7. Each setting, a value not offered, keep awake.
8. Stop rule: ticking changes nothing, saving stores ids, none ticked, off, ticks lost.
9. Proxy: asked first, stopped, started again from Telegram, an old confirmation, double tap, port taken.
10. 30 accounts with very long names and odd characters: limits of text, buttons and button data.
11. Nothing secret in anything sent. One message, edited. A deleted message is replaced by a new one.
12. The window's endpoints answer as before.
13. Telegram answers 429, 5xx or nothing: to a tap, to the progress line, to the result. A tap that waited a minute.
14. An account the proxy has not loaded; a proxy that refuses to reload; a save that fails.

## Work

1. The modules, the wiring, the test and the lines in `docs/development.md`. AGP. Depends on nothing.

## Questions and answers

None open.
