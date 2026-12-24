// Somebody else at the pipe's name. On Windows the name of a pipe is visible to all and anybody may make one
// whose name is free, for example once Agent Pool has quit. The program in the editor (route-wrapper.mjs)
// therefore obeys nothing until the app has proved it holds the key.
//
// This must stay on a real named pipe and must not be "simplified" onto a socket file: a socket proves nothing
// about the Windows way in, which is the only place where a stranger can take a name at all. So the file runs
// on Windows only, and says so rather than passing quietly everywhere else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { stop, throwawayFolder, track } from './support/cleanup.mjs';
import { until } from './support/wait.mjs';

const skip = process.platform !== 'win32' && 'a name can only be taken from us on Windows';
const SESSION = '11111111-1111-4111-8111-111111111111';
const WRAPPER = new URL('../src/server/route-wrapper.mjs', import.meta.url).pathname.slice(1);
// Echoes every line it reads, so anything that reached Claude Code's input shows up.
const ECHO = `process.stdin.setEncoding('utf8').on('data', d => process.stdout.write(d));
process.stdin.on('end', () => setTimeout(() => process.exit(0), 300));`;

/**
 * A stranger listening on a pipe whose name route.json gives, without the key. `answer` gets each line it is
 * sent and may write back; left out, it says nothing at all.
 */
async function stranger(t, { answer } = {}) {
  const dir = throwawayFolder(), path = `\\\\.\\pipe\\ap-test-${randomUUID()}`;
  const file = join(dir, 'route.json');
  writeFileSync(file, JSON.stringify({ path, key: randomBytes(32).toString('hex') }));
  const heard = [];
  const server = createServer(s => {
    s.setEncoding('utf8').on('data', d => {
      for (const l of d.split('\n').filter(Boolean)) {
        try {
          heard.push(JSON.parse(l));
        } catch {
          heard.push({ unreadable: l });
        }
      }
      answer?.(s);
    });
    s.on('error', () => {});
  });
  await new Promise((ok, no) => {
    server.once('error', no);
    server.listen(path, ok);
  });
  t.after(() => {
    server.close();
  });
  return { dir, file, heard };
}

/** The program in the editor, started on the echo program, with `file` as the door it is to use. */
function inEditor(t, dir, file) {
  const echo = join(dir, 'echo.mjs');
  writeFileSync(echo, ECHO);
  const child = track(spawn(process.execPath, [WRAPPER, file, process.execPath, echo, '--resume', SESSION],
    { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true }));
  const out = { text: '' };
  child.stdout.setEncoding('utf8').on('data', d => { out.text += d; });
  child.stdin.on('error', () => {});
  t.after(() => stop(child));
  return { child, out };
}

test('a stranger that holds the pipe and says nothing does not hold Claude Code up for long', { skip }, async t => {
  const { dir, file, heard } = await stranger(t);
  const began = Date.now();
  const { child, out } = inEditor(t, dir, file);
  child.stdin.write('{"type":"first"}\n');
  await until('Claude Code to start anyway', () => out.text.includes('first'), 20_000);
  const waited = Date.now() - began;
  assert.deepEqual(heard.map(m => Object.keys(m)), [['prove']], 'it was asked for the proof, and nothing more');
  // It is given up on after two seconds (PROOF_MS), not waited out for the whole minute a chat may take.
  assert.ok(waited < 15_000, `Claude Code started after ${waited} ms`);
  assert.equal(heard[0].prove.length, randomUUID().length, 'the nonce is a fresh id, not something guessable');
});

test('orders from a stranger that cannot prove the key never reach Claude Code', { skip }, async t => {
  const said = { from: 'a stranger, not the app' };
  const { dir, file, heard } = await stranger(t, {
    answer(s) {
      // Everything a real app would say, but with a proof it cannot have: a wrong one, then none at all.
      s.write(`${JSON.stringify({ proof: 'f'.repeat(64) })}\n`);
      s.write(`${JSON.stringify({ send: 'k1', content: [{ type: 'text', text: said.from }] })}\n`);
      s.write(`${JSON.stringify({ interrupt: 1 })}\n`);
    },
  });
  const { child, out } = inEditor(t, dir, file);
  child.stdin.write('{"type":"first"}\n');
  await until('Claude Code to start anyway', () => out.text.includes('first'), 20_000);
  child.stdin.write('{"type":"second"}\n');
  await until('a line after it', () => out.text.includes('second'), 20_000);
  assert.ok(!out.text.includes(said.from), `a stranger's message reached Claude Code: ${out.text}`);
  assert.ok(!out.text.includes('interrupt'), 'nor its interrupt');
  assert.ok(heard.every(m => 'prove' in m), `it told a stranger more than the nonce: ${JSON.stringify(heard)}`);
});

test('with no door file at all Claude Code still starts', { skip }, async t => {
  const dir = throwawayFolder();
  const { child, out } = inEditor(t, dir, join(dir, 'route.json'));
  child.stdin.write('{"type":"first"}\n');
  await until('Claude Code to start anyway', () => out.text.includes('first'), 20_000);
});
