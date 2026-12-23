import { createConnection } from 'node:net';

/** Whether something on this computer listens on a port. */
export function portOpen(port) {
  return new Promise(res => {
    const s = createConnection({ host: '127.0.0.1', port });
    const done = v => {
      s.destroy();
      res(v);
    };
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
    s.setTimeout(800, () => done(false));
  });
}
