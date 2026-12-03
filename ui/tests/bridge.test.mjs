import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const requests = [], decodes = [];
globalThis.Image = class {
  decode() { return new Promise(resolve => decodes.push({ src: this.src, resolve })); }
};
globalThis.window = { __TAURI__: {
  core: { invoke: (command, args) => new Promise(resolve => requests.push({ command, args, resolve })) },
  event: { listen: () => {} },
} };
const source = await readFile(new URL('../bridge.js', import.meta.url), 'utf8');
const { createImageSlot, createRefresh } = await import(`data:text/javascript,${encodeURIComponent(source)}`);

test('keeps the previous slide until its replacement decodes, but blanks immediately', async () => {
  const image = { removeAttribute() { delete this.src; } };
  const show = createImageSlot(image, assert.fail);
  const render = async () => {
    requests.at(-1).resolve([137, 80, 78, 71]);
    await new Promise(setImmediate);
    return decodes.at(-1);
  };
  const first = show(1, 1);
  await show(1, 1);
  assert.equal(requests.length, 1);
  (await render()).resolve();
  await first;
  const oldUrl = image.src;
  const next = show(1, 2);
  assert.equal(image.src, oldUrl);
  assert.equal(image.hidden, false);
  const replacement = await render();
  assert.equal(image.src, oldUrl);
  replacement.resolve();
  await next;
  assert.equal(image.src, replacement.src);
  await assert.rejects(fetch(oldUrl));

  const pending = show(1, 3);
  const stale = await render();
  await show(null, null);
  assert.equal(image.hidden, true);
  assert.equal(image.src, undefined);
  stale.resolve();
  await pending;
  assert.equal(image.src, undefined);
  await assert.rejects(fetch(stale.src));
  await assert.rejects(fetch(replacement.src));
});

test('rapid page changes render only the slide in flight and the latest one', async () => {
  const image = { removeAttribute() { delete this.src; } };
  const show = createImageSlot(image, assert.fail);
  const start = requests.length;
  const shown = [show(7, 1), show(7, 2), show(7, 3), show(7, 4)];
  assert.equal(requests.length - start, 1);
  for (let i = 0; i < 2; i++) {
    requests.at(-1).resolve([137, 80, 78, 71]);
    await new Promise(setImmediate);
    decodes.at(-1).resolve();
    await new Promise(setImmediate);
  }
  await Promise.all(shown);
  assert.deepEqual(requests.slice(start).map(r => r.args.page), [1, 4]);
  assert.equal(image.src, decodes.at(-1).src);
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

test('thumbnail slots request a bounded render size; others omit it', () => {
  const before = requests.length;
  void createImageSlot({ removeAttribute() {} }, assert.fail, 640)(7, 1);
  void createImageSlot({ removeAttribute() {} }, assert.fail)(7, 1);
  assert.deepEqual(requests.slice(before).map(r => r.args), [{ deckId: 7, page: 1, maxSide: 640 }, { deckId: 7, page: 1 }]);
});

test('a failed render hides the image and retries; navigation cancels the retry', async () => {
  const timers = [], realSet = globalThis.setTimeout, RealImage = globalThis.Image, tick = () => new Promise(realSet.bind(null, r => r(), 0));
  globalThis.setTimeout = (fn) => timers.push(fn);
  const decodeWith = (ok) => { globalThis.Image = class { decode() { return ok ? Promise.resolve() : Promise.reject(new Error('bad')); } }; };
  try {
    const image = { hidden: false, src: 'x', removeAttribute() { delete this.src; } }, errors = [];
    const show = createImageSlot(image, e => errors.push(e));
    decodeWith(false);
    let p = show(7, 2);
    requests.at(-1).resolve([1]);
    await p;
    assert.equal(image.hidden, true);
    assert.equal(image.src, undefined);
    assert.equal(errors.length, 1);
    assert.equal(timers.length, 1);
    decodeWith(true);
    timers.shift()();
    await tick();
    requests.at(-1).resolve([1]);
    await tick();
    assert.equal(image.hidden, false);
    assert.ok(image.src);
    decodeWith(false);
    p = show(7, 3);
    requests.at(-1).resolve([1]);
    await p;
    await show(null, null);
    const before = requests.length;
    timers.shift()();
    await tick();
    assert.equal(requests.length, before);
  } finally { globalThis.setTimeout = realSet; globalThis.Image = RealImage; }
});

test('render retries are capped at two per key', async () => {
  const timers = [], realSet = globalThis.setTimeout, RealImage = globalThis.Image;
  globalThis.setTimeout = (fn) => timers.push(fn);
  globalThis.Image = class { decode() { return Promise.reject(new Error('bad')); } };
  const tick = () => new Promise(r => realSet(r, 0));
  try {
    const show = createImageSlot({ removeAttribute() {} }, () => {});
    const start = requests.length;
    const p = show(9, 1);
    requests.at(-1).resolve([1]);
    await p;
    for (let i = 0; i < 3 && timers.length; i++) {
      timers.shift()();
      await tick();
      requests.at(-1).resolve([1]);
      await tick();
    }
    assert.equal(requests.length - start, 3);
    assert.equal(timers.length, 0);
  } finally { globalThis.setTimeout = realSet; globalThis.Image = RealImage; }
});
