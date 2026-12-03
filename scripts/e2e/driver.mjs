import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

export const port = Number(process.env.TAURI_WEBDRIVER_PORT ?? 4445);
assert(Number.isInteger(port) && port > 0 && port <= 65535, 'Invalid TAURI_WEBDRIVER_PORT');
const base = `http://127.0.0.1:${port}`;
const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf';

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

/** Opens a WebDriver session on the presenter window and returns helpers that drive the real UI. */
export async function connect() {
  const { sessionId } = await request('/session', 'POST', {
    capabilities: { alwaysMatch: { 'wdio:tauriServiceOptions': { windowLabel: 'presenter' } } },
  });
  const session = (path, method, body) => request(`/session/${sessionId}${path}`, method, body);
  const evaluate = (script, ...args) => session('/execute/sync', 'POST', { script, args });
  const switchTo = handle => session('/window', 'POST', { handle });
  const find = async selector => (await session('/element', 'POST', { using: 'css selector', value: selector }))[ELEMENT];
  const click = async selector => session(`/element/${await find(selector)}/click`, 'POST', {});

  /** Polls `script` (a function body returning a truthy value) until it passes; returns that value. */
  async function waitFor(script, what, ms = 10_000) {
    const deadline = Date.now() + ms;
    do {
      const value = await evaluate(script);
      if (value) return value;
      await delay(100);
    } while (Date.now() < deadline);
    assert.fail(`Timed out waiting for ${what}`);
  }
  const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
  const text = selector => evaluate(`return ${q(selector)}?.textContent.trim() ?? null`);
  const attr = (selector, name) => evaluate(`return ${q(selector)}?.getAttribute(${JSON.stringify(name)}) ?? null`);
  const prop = (selector, name) => evaluate(`return ${q(selector)}?.[${JSON.stringify(name)}] ?? null`);
  /** Waits for a presenter or audience image to load. `previous` rejects an unchanged picture. */
  async function rendered(selector, previous = '') {
    return waitFor(`const i = ${q(selector)};
      return i && !i.hidden && i.complete && i.naturalWidth > 0 && i.src !== ${JSON.stringify(previous)} ? i.src : null;`,
      `${selector} to render`);
  }
  /** Clicks a control that lives in a top-bar menu by opening its menu first. */
  async function menuClick(selector) {
    await click(`details.menu:has(${selector}) > summary`);
    await click(selector);
  }
  /** Sends a keydown the way the keyboard does; the app's shortcut handler reads only key, code and modifiers. */
  const press = (key, mods = {}) => evaluate(
    `const e = (type) => new KeyboardEvent(type, { key: ${JSON.stringify(key)}, code: ${JSON.stringify(/^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key)}, bubbles: true, cancelable: true, ...${JSON.stringify(mods)} });
     (document.activeElement ?? document.body).dispatchEvent(e('keydown')); window.dispatchEvent(e('keyup'));`);
  /** Sets a form field the way a user edit does and fires the event the app listens for. */
  const fill = (selector, value, event = 'input') => evaluate(
    `const el = ${q(selector)}; el.value = ${JSON.stringify(String(value))}; el.dispatchEvent(new Event(${JSON.stringify(event)}, { bubbles: true }));`);
  async function screenshot(dir, name) {
    const png = Buffer.from(await session('/screenshot'), 'base64');
    assert(png.subarray(1, 4).toString() === 'PNG' && png.length > 200, `${name}: not a PNG`);
    await mkdir(dir, { recursive: true });
    await writeFile(`${dir}/${name}.png`, png);
    return png;
  }
  return {
    session, evaluate, switchTo, click, menuClick, waitFor, text, attr, prop, rendered, press, fill, screenshot,
    close: () => session('', 'DELETE'),
  };
}
