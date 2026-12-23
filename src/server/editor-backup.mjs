// Copies of an editor's settings file, made before each change to it and never written over.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** @returns the path of the new copy of `text`, or null when there was nothing to keep */
export async function backupSettings(dir, id, text) {
  if (!text) return null;
  await mkdir(dir, { recursive: true });
  const stem = join(dir, `${id}-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  // Two can be made in one millisecond. "_" sorts after ".", so the names stay in order.
  for (let n = 0; ; n++) {
    const file = `${stem}${n ? `_${String(n).padStart(3, '0')}` : ''}.settings.json`;
    try {
      await writeFile(file, text, { flag: 'wx' });
      return file;
    } catch (e) {
      if (e.code !== 'EEXIST' || n === 999) throw e;
    }
  }
}
