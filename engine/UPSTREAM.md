Vendored from https://github.com/KarpelesLab/teamclaude at commit eac8cf4 (v1.1.36), MIT license (see LICENSE).
Only the runtime files are kept: src/, claude-code/ (plugin), package.json, LICENSE, README.md.

Local changes:
- `src/server.js`: the browser dashboard route (`GET /teamclaude/dashboard`) is removed; the Agent Pool app shows the same information.
- `src/server.js`: `GET /teamclaude/chats` lists the session ids seen lately, for the app's Telegram feature.
- `src/stop-guard.js` (new), its call in `forwardRequest` in `src/server.js`, `stopped` in `getStatus` in `src/account-manager.js`, and `stopWhenOut` in `src/index.js`: stops serving when the accounts the user chose are out of quota.
- `src/pool-rules.js` (new) and its call in `forwardRequest` in `src/server.js`: adds the user's global rules to every model request.
- `src/server.js`: `pathRefusal` lets only request targets that are paths be forwarded, checked before an account is chosen.
- `src/server.js` (`relayHead` and its two calls, the refusal in `relayUpgrade`) and `serveLocalAIPassthrough` in `src/local-ai.js`: an answer whose status or headers cannot be passed on gives 502.
