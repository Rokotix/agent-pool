// Downloads a file of a release, and checks that it arrived as it was published.

const { createHash } = require('node:crypto');
const { createWriteStream, rmSync } = require('node:fs');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

/**
 * @param file { url, size, sha512 } from latest-mac.yml @param dest where to @param feedUrl where the release's files are
 * @param set shows the progress. Throws when it cannot be downloaded or written, or is damaged; then `dest` is gone.
 */
async function download(file, dest, { feedUrl, set }) {
  const res = await fetch(new URL(file.url, feedUrl).toString());
  if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status}).`);
  const total = Number(res.headers.get('content-length')) || file.size || 0;
  const hash = createHash('sha512');
  let got = 0, shown = -1;
  async function* counted(chunks) {
    for await (const chunk of chunks) {
      hash.update(chunk);
      got += chunk.length;
      const pct = total ? Math.floor(got * 100 / total) : null;
      if (pct !== shown) set({ progress: pct });
      shown = pct;
      yield chunk;
    }
  }
  try {
    await pipeline(Readable.fromWeb(res.body), counted, createWriteStream(dest));
    if (file.sha512 && hash.digest('base64') !== file.sha512) {
      throw new Error('The download is damaged (checksum mismatch). Try again.');
    }
  } catch (e) {
    rmSync(dest, { force: true });
    throw e;
  }
}

module.exports = { download };
