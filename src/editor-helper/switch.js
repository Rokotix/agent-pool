// Connected to Agent Pool, or no longer: Claude Code starts new chats accordingly, but what is open keeps the connection it
// began with. So every window that is older than the change is loaded again, once nothing in it would be lost.
//
// Agent Pool puts `ask.json` into a folder for each editor. A window that it is about writes `<its process>.json` there, and
// Agent Pool then adds to `ask.json` what the chats of that window do.
const { readdir, readFile, realpath, rename, writeFile } = require('node:fs/promises');
const { join } = require('node:path');

const BEGAN = Date.now() - process.uptime() * 1000;
const read = file => readFile(file, 'utf8').then(JSON.parse).catch(() => null);      // taken back, or none

/**
 * @param folder where Agent Pool asks @param root the folder of this editor's program
 * @param mayLoad (about) => RELOAD, or what speaks against loading the window again
 */
exports.createSwitch = ({ folder, root, mayLoad, RELOAD }) => {
  let here = null;
  const about = async ask => {
    here ??= await realpath(root).catch(() => root);
    return ask?.root === here && ask.at > BEGAN && Date.now() < ask.until;
  };
  async function answer(dir, ask) {
    const mine = ask.windows?.[process.pid];
    let result = 'here';
    if (mine) result = mine.unknown ? 'at-work' : await mayLoad({ ...mine, until: ask.until });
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
