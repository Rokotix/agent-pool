// The program that editors start instead of Claude Code (claudeCode.claudeProcessWrapper), so that messages from
// Telegram reach the chat that is open there. It lives in the data folder, and whatever is missing later, Claude
// Code still starts.

import { chmod, copyFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasWindowsProgram, installWindowsProgram } from './editor-program-windows.mjs';

const WIN = process.platform === 'win32';
const HERE = dirname(fileURLToPath(import.meta.url)), SCRIPT = 'route-wrapper.mjs';
const SCRIPTS = ['route-link.mjs', SCRIPT];      // the one that is started comes last
/** Whether this copy of the app has what it needs. On Windows that is made when the app is built. */
export const HAS_PROGRAM = !WIN || hasWindowsProgram();
export const PROGRAM = WIN ? 'claude-in-editor.exe' : 'claude-in-editor.sh';

const q = s => `'${String(s).replace(/'/g, "'\\''")}'`;
const shell = (js, sock) => `#!/bin/sh
# Written by Agent Pool (Settings > Telegram): lets messages from Telegram into the
# chat that is open in the editor. Set as claudeCode.claudeProcessWrapper; without Agent Pool it only starts Claude Code.
case " $* " in *" --input-format stream-json "*) ;; *) exec "$@" ;; esac
[ -x ${q(process.execPath)} ] && [ -f ${q(js)} ] || exec "$@"
ELECTRON_RUN_AS_NODE=1 exec ${q(process.execPath)} ${q(js)} ${q(sock)} "$@"
`;

/**
 * Puts the program into `dir`. Rejects when it would not run.
 * @param sock what routes.mjs listens on
 *
 * Takes these two and nothing else, on purpose. installWindowsProgram() also knows where the launcher was built,
 * which only its tests ever pass: leave that out of this signature, so that nothing a request or a settings file
 * carries can decide which program is put in the editors.
 */
export async function installProgram({ dir, sock }) {
  const js = join(dir, SCRIPT), program = join(dir, PROGRAM);
  for (const name of SCRIPTS) {
    const file = join(dir, name);
    await copyFile(join(HERE, name), `${file}.tmp`);
    await rename(`${file}.tmp`, file);
  }
  if (WIN) return installWindowsProgram({ dir, js, sock, program });
  await writeFile(`${program}.tmp`, shell(js, sock));
  await chmod(`${program}.tmp`, 0o700);
  await rename(`${program}.tmp`, program);
}
