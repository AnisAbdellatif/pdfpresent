// Starts a fresh e2e instance on a temporary copy of the fixture deck, runs the suite, then stops the app.
// Usage (repo root, PDFium staged): node scripts/e2e/run.mjs [--smoke]
import { spawn } from 'node:child_process';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const win = process.platform === 'win32';
const interrupted = new AbortController();
let code = 1;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    code = signal === 'SIGINT' ? 130 : 143;
    interrupted.abort(new Error(signal));
  });
}

// The listener is released before Cargo starts; another process can still claim the port in that gap.
async function availablePort() {
  const override = process.env.TAURI_WEBDRIVER_PORT;
  const chosen = override === undefined ? 0 : Number(override);
  if (!Number.isInteger(chosen) || chosen < 0 || chosen > 65535 || (override !== undefined && !chosen)) {
    throw new Error('Invalid TAURI_WEBDRIVER_PORT');
  }
  const server = createServer();
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(chosen, '127.0.0.1', resolve);
    });
    const port = server.address().port;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    return port;
  } finally {
    if (server.listening) server.close();
  }
}

function start(command, args, env) {
  const child = spawn(command, args, { env, stdio: 'inherit', detached: !win });
  const done = new Promise(resolve => {
    child.once('error', error => resolve({ error }));
    child.once('close', (status, signal) => resolve({ status, signal }));
  });
  return { child, done };
}

async function stop(processTree) {
  if (!processTree?.child.pid) return;
  const pid = processTree.child.pid;
  if (win) {
    const killer = start('taskkill', ['/pid', String(pid), '/t', '/f'], process.env);
    await Promise.race([killer.done, delay(5_000, undefined, { ref: false })]);
  } else {
    try { process.kill(-pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    await Promise.race([processTree.done, delay(3_000, undefined, { ref: false })]);
    // Cargo may have exited while its detached descendant still lives.
    try { process.kill(-pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  }
  await Promise.race([processTree.done, delay(2_000, undefined, { ref: false })]);
}

let dir, app, tests;
try {
  dir = await mkdtemp(join(tmpdir(), 'pdfpresent-e2e-'));
  const pdf = join(dir, 'two-pages.pdf');
  await copyFile('crates/presenter-core/tests/fixtures/two-pages.pdf', pdf);
  const port = await availablePort();
  if (interrupted.signal.aborted) throw interrupted.signal.reason;
  const env = { ...process.env, PDFPRESENT_E2E: '1', TAURI_WEBDRIVER_PORT: String(port), E2E_PDF: pdf };
  if (process.platform === 'linux') {
    for (const [key, name] of [['XDG_CONFIG_HOME', 'config'], ['XDG_DATA_HOME', 'data'], ['XDG_CACHE_HOME', 'cache']]) {
      env[key] = join(dir, name);
    }
  }
  app = start('cargo', ['run', '--locked', '--features', 'e2e', '--', pdf], env);
  const deadline = Date.now() + 300_000; // first run compiles
  while (true) {
    if (interrupted.signal.aborted) throw interrupted.signal.reason;
    const ready = await Promise.race([
      fetch(`http://127.0.0.1:${port}/status`, {
        signal: AbortSignal.any([AbortSignal.timeout(1_000), interrupted.signal]),
      }).then(response => response.ok, error => {
        if (interrupted.signal.aborted) throw error;
        return false;
      }),
      app.done.then(({ status, signal, error }) => {
        throw new Error(`The app exited before WebDriver started: ${error?.message ?? signal ?? status}`);
      }),
    ]);
    if (ready) break;
    if (Date.now() >= deadline) throw new Error('The app did not start within 300 seconds');
    await delay(500, undefined, { signal: interrupted.signal });
  }
  const args = process.argv.includes('--smoke') ? ['scripts/e2e-smoke.mjs'] : ['--test', 'scripts/e2e/suite.test.mjs'];
  tests = start(process.execPath, args, env);
  const result = await Promise.race([
    tests.done,
    delay(180_000, undefined, { signal: interrupted.signal, ref: false }).then(() => {
      throw new Error('E2E tests exceeded 180 seconds');
    }),
  ]);
  if (interrupted.signal.aborted) throw interrupted.signal.reason;
  if (result.error) throw result.error;
  code = result.status ?? 1;
} catch (error) {
  console.error(error);
  if (!interrupted.signal.aborted) code = 1;
} finally {
  for (const child of [tests, app]) {
    try { await stop(child); } catch (error) { console.error(error); code = 1; }
  }
  if (dir) {
    try { await rm(dir, { recursive: true, force: true }); } catch (error) { console.error(error); code = 1; }
  }
  process.exitCode = code;
}
