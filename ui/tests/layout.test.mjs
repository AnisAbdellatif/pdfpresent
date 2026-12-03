import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../layout.js', import.meta.url), 'utf8');
const { LAYOUT_KEY, defaultLayout, normalizeLayout, loadLayout, saveLayout, isDefaultLayout } =
  await import(`data:text/javascript,${encodeURIComponent(source)}`);
const memory = (init = {}) => ({ data: { ...init }, getItem(k) { return this.data[k] ?? null; }, setItem(k, v) { this.data[k] = v; } });

test('defaults are fresh ordered instances', () => {
  const a = defaultLayout();
  assert.deepEqual(a.map(e => [e.id, e.visible, e.width, e.height]),
    [['current', true, 3, 'auto'], ['next', true, 1, 'auto'], ['notes', true, 3, 'auto'], ['timing', true, 1, 'auto']]);
  a[0].width = 4;
  assert.equal(defaultLayout()[0].width, 3);
  assert.ok(isDefaultLayout(defaultLayout()));
  assert.ok(!isDefaultLayout(a));
});

test('invalid JSON, wrong types and missing storage give defaults', () => {
  assert.deepEqual(loadLayout(memory({ [LAYOUT_KEY]: '{oops' })), defaultLayout());
  assert.deepEqual(loadLayout(memory()), defaultLayout());
  assert.deepEqual(loadLayout(null), defaultLayout());
  for (const v of [null, 5, 'x', {}, undefined]) assert.deepEqual(normalizeLayout(v), defaultLayout());
});

test('partial values default per field; duplicates, unknown and missing ids canonicalized', () => {
  const got = normalizeLayout([
    { id: 'notes', width: 9, height: 'tall', visible: 'yes', extra: 1 },
    { id: 'bogus', width: 2 },
    null,
    { id: 'notes', width: 1, visible: false },
    { id: 'current', width: 2.5, height: 'huge', visible: false },
  ]);
  assert.deepEqual(got, [
    { id: 'notes', visible: true, width: 3, height: 'tall' },
    { id: 'current', visible: false, width: 3, height: 'auto' },
    { id: 'next', visible: true, width: 1, height: 'auto' },
    { id: 'timing', visible: true, width: 1, height: 'auto' },
  ]);
});

test('customized layout round-trips exactly; all hidden preserved; reset', () => {
  const s = memory();
  const custom = [
    { id: 'timing', visible: false, width: 4, height: 'short' },
    { id: 'notes', visible: false, width: 2, height: 'tall' },
    { id: 'current', visible: false, width: 1, height: 'short' },
    { id: 'next', visible: false, width: 4, height: 'tall' },
  ];
  saveLayout(custom, s);
  assert.deepEqual(loadLayout(s), custom);
  assert.ok(!isDefaultLayout(custom));
  saveLayout(defaultLayout(), s);
  assert.ok(isDefaultLayout(loadLayout(s)));
});

test('unavailable or throwing storage never throws', () => {
  const bad = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } };
  assert.deepEqual(loadLayout(bad), defaultLayout());
  assert.doesNotThrow(() => saveLayout(defaultLayout(), bad));
  assert.doesNotThrow(() => saveLayout(defaultLayout(), {}));
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('denied'); } });
  try {
    assert.deepEqual(loadLayout(), defaultLayout());
    assert.doesNotThrow(() => saveLayout(defaultLayout()));
  } finally {
    if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete globalThis.localStorage;
  }
});
