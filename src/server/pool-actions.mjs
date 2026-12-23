// What the window's endpoints and the Telegram bot both do with the pool, with the same checks and the same queue.
// Each throws with what to tell the user.

export function createPoolActions({
  remote, orderly, isAutoOrder, setAutoOrder, saveAppSettings, awake, syncAwake, checkArgs, runCapture, startProxy, stopProxy, overview,
}) {
  return {
    overview,
    /** Both return why it was refused, or null. */
    startProxy, stopProxy,
    /** @param list the accounts, top first, or what gives them: that is called once no other change of the order is under way */
    setOrder: list => orderly(async () => {
      if (isAutoOrder()) throw new Error('Auto order is on. Turn it off to set the order by hand.');
      await remote.editConfig({ op: 'order', accounts: typeof list === 'function' ? await list() : list });
      await remote.reloadProxy();
    }),
    setAutoOrder: on => orderly(() => setAutoOrder(on)),
    /** Stop serving when the chosen accounts are out of quota (engine/src/stop-guard.js). */
    async setStopRule({ mode, accounts }) {
      await remote.editConfig({ op: 'stop', mode, accounts });
      await remote.reloadProxy();
    },
    async setAwake(on) {
      if (on && !awake.supported) throw new Error('Keeping the computer awake needs the desktop app on this system.');
      await saveAppSettings({ keepAwake: on });
      syncAwake();
    },
    /** One command of the engine, run to its end: { code, out, err }. */
    async command(args) {
      const bad = checkArgs(args);
      if (bad) throw new Error(bad);
      return runCapture(args, 60_000);
    },
  };
}
