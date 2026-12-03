import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const requests = [];
globalThis.window = { __TAURI__: {
  core: { invoke: (command, args) => new Promise(resolve => requests.push({ command, args, resolve })) },
  event: { listen: () => {} },
} };
const source = await readFile(new URL('../bridge.js', import.meta.url), 'utf8');
const { createImageSlot, createRefresh } = await import(`data:text/javascript,${encodeURIComponent(source)}`);

test('deck and page changes replace images; black drops pending renders', async () => {
  const image = { removeAttribute() { delete this.src; } };
  const show = createImageSlot(image, assert.fail);
  const old = show(1, 1);
  await show(1, 1);
  assert.equal(requests.length, 1);
  const newest = show(2, 1);
  requests[1].resolve([137, 80, 78, 71]);
  await newest;
  const url = image.src;
  assert.deepEqual([...new Uint8Array(await (await fetch(url)).arrayBuffer())], [137, 80, 78, 71]);
  requests[0].resolve(new Uint8Array([0]));
  await old;
  assert.equal(image.src, url);
  const pending = show(2, 2);
  await show(null, null);
  requests[2].resolve(new Uint8Array([0]));
  await pending;
  assert.equal(image.hidden, true);
  assert.equal(image.src, undefined);
  await assert.rejects(fetch(url));
});

test('overlapping state refreshes coalesce without losing the latest refresh', async () => {
  let finish, version = 0;
  const rendered = [];
  const refresh = createRefresh(() => ++version === 1 ? new Promise(resolve => { finish = resolve; }) : version,
    state => rendered.push(state));
  const first = refresh();
  await Promise.all([refresh(), refresh(), refresh()]);
  finish(1);
  await first;
  assert.deepEqual(rendered, [1, 2]);
});
