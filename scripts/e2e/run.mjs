// Starts a fresh e2e instance on a temporary copy of the fixture deck, runs the suite, then stops the app.
// Usage (repo root, PDFium staged): node scripts/e2e/run.mjs [--smoke]
import { spawn, spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { port } from './driver.mjs';

const dir = await mkdtemp(join(tmpdir(), 'pdfpresent-e2e-'));
const pdf = join(dir, 'two-pages.pdf');
await copyFile('crates/presenter-core/tests/fixtures/two-pages.pdf', pdf);
const win = process.platform === 'win32';
const env = { ...process.env, PDFPRESENT_E2E: '1', TAURI_WEBDRIVER_PORT: String(port), E2E_PDF: pdf };
const app = spawn('cargo', ['run', '--locked', '--features', 'e2e', '--', pdf], { env, stdio: 'inherit', detached: !win });
const stop = () => win ? spawnSync('taskkill', ['/pid', String(app.pid), '/t', '/f']) : process.kill(-app.pid, 'SIGTERM');
let code = 1;
try {
  const deadline = Date.now() + 300_000; // first run compiles
  while (!(await fetch(`http://127.0.0.1:${port}/status`).then(r => r.ok, () => false))) {
    if (app.exitCode !== null || Date.now() > deadline) throw new Error('The app did not start');
    await delay(500);
  }
  const target = process.argv.includes('--smoke') ? 'scripts/e2e-smoke.mjs' : '--test';
  const args = target === '--test' ? ['--test', 'scripts/e2e/suite.test.mjs'] : [target];
  code = spawnSync(process.execPath, args, { env, stdio: 'inherit' }).status ?? 1;
} finally {
  if (app.exitCode === null) stop();
  await rm(dir, { recursive: true, force: true });
}
process.exit(code);
