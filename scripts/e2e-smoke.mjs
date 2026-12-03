import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const port = Number(process.env.TAURI_WEBDRIVER_PORT ?? 4445);
assert(Number.isInteger(port) && port > 0 && port <= 65535, 'Invalid TAURI_WEBDRIVER_PORT');
const base = `http://127.0.0.1:${port}`;

async function request(path, method = 'GET', body) {
  const response = await fetch(`${base}${path}`, {
    method,
    ...(body === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
    signal: AbortSignal.timeout(15_000),
  });
  const { value } = await response.json();
  assert(response.ok, `${method} ${path}: ${value?.message ?? response.status}`);
  return value;
}

const { sessionId } = await request('/session', 'POST', {
  capabilities: { alwaysMatch: { 'wdio:tauriServiceOptions': { windowLabel: 'presenter' } } },
});
const session = (path, method, body) => request(`/session/${sessionId}${path}`, method, body);
const evaluate = script => session('/execute/sync', 'POST', { script, args: [] });
const switchTo = handle => session('/window', 'POST', { handle });
async function click(selector) {
  const element = await session('/element', 'POST', { using: 'css selector', value: selector });
  await session(`/element/${element['element-6066-11e4-a52e-4f735466cecf']}/click`, 'POST', {});
}
async function rendered(selector, page, previous = '') {
  const script = `const image = document.querySelector(${JSON.stringify(selector)});
    return image && !image.hidden && image.complete && image.naturalWidth > 0
      && (${page} === null || document.querySelector('#slide-progress')?.value === ${page})
      ? image.src : null;`;
  const deadline = Date.now() + 10_000;
  do {
    const src = await evaluate(script);
    if (src && src !== previous) return src;
    await delay(100);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${selector}${page === null ? '' : ` on page ${page}`}`);
}

try {
  const firstPresenter = await rendered('#current', 1);
  await click('#audience-toggle');
  await switchTo('audience');
  const firstAudience = await rendered('#slide', null);
  await switchTo('presenter');
  await click('#next-button');
  await rendered('#current', 2, firstPresenter);
  await switchTo('audience');
  await rendered('#slide', null, firstAudience);
  console.log('Presenter and audience rendered both slides.');
} catch (error) {
  const screenshot = await session('/screenshot').catch(() => null);
  if (screenshot) {
    await writeFile('e2e-failure.png', Buffer.from(screenshot, 'base64'));
    console.error('Screenshot: e2e-failure.png');
  }
  throw error;
} finally {
  await session('', 'DELETE');
}
