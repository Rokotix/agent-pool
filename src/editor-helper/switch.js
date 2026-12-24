// Connected to Agent Pool, or no longer: Claude Code starts new chats accordingly, but what is open keeps the connection it
// began with. So a window with a chat from before the change is loaded again, once nothing in it would be lost.
//
// Agent Pool puts `ask.json` into a folder for each editor. A window that it is about writes `<its process>.json` there, and
// Agent Pool then adds to `ask.json` what the chats of that window do.
const { readdir, readFile, realpath, rename, stat, writeFile } = require('node:fs/promises');
const { join } = require('node:path');

const BEGAN = Date.now() - process.uptime() * 1000;
const read = file => readFile(file, 'utf8').then(JSON.parse).catch(() => null);      // taken back, or none
function isAlive(pid) {
  try {
    return process.kill(pid, 0);
  } catch (e) { return e.code === 'EPERM'; }
}
/** Whether a chat began, or one did anything, since Agent Pool looked. It may run something by now. */
async function moved({ sessions, known, seen }, others) {
  const names = await readdir(sessions).catch(() => []);
  const began = names.map(name => Number(name.match(/^(\d+)\.json$/)?.[1])).filter(pid => pid && !known.includes(pid));
  const times = await Promise.all(others.map(o => stat(o.list).then(s => s.mtimeMs, () => Infinity)));
  return began.some(isAlive) || times.some(at => at > seen);
}

/**
 * @param folder where Agent Pool asks, or null @param root the folder of this editor's program
 * @param mayLoad (about) => RELOAD, or what speaks against loading the window again
 * @param hasChatTab whether a tab of Claude Code is open
 */
exports.createSwitch = ({ folder, root, mayLoad, hasChatTab, RELOAD }) => {
  let here = null;
  const about = async ask => {
    here ??= await realpath(root).catch(() => root);
    return ask?.root === here && ask.at > BEGAN && Date.now() < ask.until;
  };
  async function resultFor(ask, mine) {
    if (!mine) return 'here';
    if (mine.unknown) return 'at-work';
    // A tab without any chat asks for the sign-in, which is not needed any more.
    if (!mine.older && (mine.others.length || !hasChatTab())) return 'nothing';
    const result = await mayLoad({ ...mine, until: ask.until });
    return result === RELOAD && await moved(ask, mine.others) ? 'at-work' : result;
  }
  async function answer(dir, ask) {
    const result = await resultFor(ask, ask.windows?.[process.pid]);
    const file = join(dir, `${process.pid}.json`);
    await writeFile(`${file}.tmp`, JSON.stringify({ result }), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
    return result === RELOAD;
  }
  return {
    /** True when this window is to be loaded again now. */
    async look() {
      if (!folder || !root) return false;
      for (const name of await readdir(folder).catch(() => [])) {
        const dir = join(folder, name), ask = await read(join(dir, 'ask.json'));
        if (await about(ask)) return answer(dir, ask);
      }
      return false;
    },
  };
};
