// Makes what Windows needs for messages from Telegram into chats that are open in an editor, in an empty build/windows/:
// see src/server/windows-launcher-build.mjs. `npm run dist:win` calls it, on Windows only, so that the package has it;
// an app that runs from source makes it by itself.

import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { madeIn } from '../src/server/editor-program-windows.mjs';
import { ROOT } from '../src/server/environment.mjs';
import { buildLauncher, plainNode } from '../src/server/windows-launcher-build.mjs';

function fail(why) {
  console.error(why);
  process.exit(1);
}

if (process.platform !== 'win32') fail('The Windows app can only be built on Windows: its launcher needs the compiler that is part of it.');
const made = madeIn(ROOT);
rmSync(made, { recursive: true, force: true });
await buildLauncher({ node: await plainNode() }).catch(e => fail(e.message));
if (process.env.CI && !existsSync(join(made, 'node-LICENSE'))) fail('The licence of Node has to go with it, and was not beside it.');
console.log(`Made ${made}`);
