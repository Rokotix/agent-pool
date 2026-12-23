// Makes what Windows needs for messages from Telegram into chats that are open in an editor, in build/windows/:
// the launcher (src/windows/claude-in-editor.cs) and the Node it starts, which is the one this script runs on.
// Runs on Windows only; `npm run dist:win` calls it. The compiler is the one that is part of Windows.

import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'), OUT = join(ROOT, 'build', 'windows');

function fail(why) {
  console.error(why);
  process.exit(1);
}

if (process.platform !== 'win32') fail('The Windows app can only be built on Windows: its launcher needs the compiler that is part of it.');
const compiler = join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
if (!existsSync(compiler)) fail(`The C# compiler of Windows is missing: ${compiler}`);

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
execFileSync(compiler, [
  '/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/warnaserror+', `/out:${join(OUT, 'claude-in-editor.exe')}`,
  join(ROOT, 'src', 'windows', 'claude-in-editor.cs'),
  join(ROOT, 'src', 'windows', 'win32-calls.cs'),
], { stdio: 'inherit' });
copyFileSync(process.execPath, join(OUT, `node-${process.versions.node}.exe`));
const licence = join(dirname(process.execPath), 'LICENSE');
if (existsSync(licence)) copyFileSync(licence, join(OUT, 'node-LICENSE'));
else if (process.env.CI) fail(`The licence of Node has to go with it, and is not there: ${licence}`);
console.log(`Made ${OUT}`);
