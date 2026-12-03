import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

let root, listener;
before(async () => {
  root = await mkdtemp(join(tmpdir(), 'pdfpresent-runner-test-'));
  await mkdir(join(root, 'bin'));
  await writeFile(join(root, 'bin', 'cargo'), '#!/bin/sh\nprintf invoked > "$CARGO_MARKER"\nexit 17\n');
  await chmod(join(root, 'bin', 'cargo'), 0o755);
});
after(async () => {
  if (listener?.listening) await new Promise(resolve => listener.close(resolve));
  if (root) await rm(root, { recursive: true, force: true });
});

async function run(port) {
  const marker = join(root, 'marker');
  const child = spawn(process.execPath, ['scripts/e2e/run.mjs', '--smoke'], {
    env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, TMPDIR: root,
      CARGO_MARKER: marker, ...(port === undefined ? {} : { TAURI_WEBDRIVER_PORT: String(port) }) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk; });
  const status = await Promise.race([
    new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    }),
    new Promise((_, reject) => setTimeout(() => { child.kill('SIGKILL'); reject(new Error('runner hung')); }, 10_000).unref()),
  ]);
  return { status, output };
}

const onPosix = { skip: process.platform === 'win32' ? 'uses a POSIX fake cargo executable' : false };

test('occupied loopback override never contacts listener or launches Cargo', onPosix, async () => {
  listener = createServer();
  let requests = 0;
  listener.on('connection', () => { requests++; });
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const { status, output } = await run(listener.address().port);
  assert.notEqual(status, 0);
  assert.match(output, /EADDRINUSE/);
  assert.equal(requests, 0);
  assert.deepEqual(await readdir(root), ['bin']);
});

test('early Cargo exit reports failure and removes fixture', onPosix, async () => {
  const { status, output } = await run();
  assert.notEqual(status, 0);
  assert.match(output, /The app exited before WebDriver started: 17/);
  assert.deepEqual(await readdir(root), ['bin', 'marker']);
});
