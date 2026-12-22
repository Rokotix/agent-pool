Vendored from https://github.com/KarpelesLab/teamclaude at commit eac8cf4 (v1.1.36), MIT license (see LICENSE).
Only the runtime files are kept: src/, claude-code/ (plugin), package.json, LICENSE, README.md.

Local changes:
- `src/server.js`: the browser dashboard route (`GET /teamclaude/dashboard`) is removed; the Agent Pool app shows the same information.
- `src/pool-rules.js` (new) and its call in `forwardRequest` in `src/server.js`: adds the user's global rules to every model request.
