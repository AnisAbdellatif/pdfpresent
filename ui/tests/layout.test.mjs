import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../layout.js', import.meta.url), 'utf8');
const { LAYOUT_KEY, defaultCells, fits, findSpot, normalizeCells, normalizeStore, loadStore, saveStore } =
  await import(`data:text/javascript,${encodeURIComponent(source)}`);
const memory = (init = {}) => ({ data: { ...init }, getItem(k) { return this.data[k] ?? null; }, setItem(k, v) { this.data[k] = v; } });

test('default layout is valid, overlap-free and survives normalization', () => {
  assert.deepEqual(normalizeCells(defaultCells()), defaultCells());
  assert.deepEqual(normalizeStore(null), { cells: defaultCells(), saved: [] });
  for (const v of [null, 5, 'x', [], undefined]) assert.deepEqual(normalizeCells(v), defaultCells());
});

test('fits rejects out-of-grid, undersized and overlapping rects but allows a widget over itself', () => {
  const cells = { current: { x: 0, y: 0, w: 6, h: 4 } };
  assert.ok(fits(cells, 'current', { x: 1, y: 1, w: 6, h: 4 }));
  assert.ok(!fits(cells, 'next', { x: 5, y: 3, w: 3, h: 3 }));
  assert.ok(fits(cells, 'next', { x: 6, y: 0, w: 3, h: 3 }));
  assert.ok(!fits({}, 'next', { x: 10, y: 0, w: 3, h: 3 }));
  assert.ok(!fits({}, 'next', { x: 0, y: 0, w: 1, h: 3 }));
  assert.ok(!fits({}, 'next', { x: 0.5, y: 0, w: 3, h: 3 }));
});

test('normalization drops unknown ids, bad rects and overlaps but keeps an empty layout', () => {
  const got = normalizeCells({
    current: { x: 0, y: 0, w: 6, h: 4 },
    next: { x: 3, y: 0, w: 3, h: 3 },
    notes: { x: 0, y: 0, w: 99, h: 1 },
    timing: { x: 6, y: 0, w: 3, h: 3, extra: 1 },
    bogus: { x: 9, y: 0, w: 3, h: 3 },
  });
  assert.deepEqual(got, { current: { x: 0, y: 0, w: 6, h: 4 }, timing: { x: 6, y: 0, w: 3, h: 3 } });
  assert.deepEqual(normalizeCells({}), {});
});

test('findSpot uses the first free area, shrinks to fit, and reports a full grid', () => {
  assert.deepEqual(findSpot({}, 'next'), { x: 0, y: 0, w: 3, h: 3 });
  const left = { current: { x: 0, y: 0, w: 11, h: 8 } };
  assert.equal(findSpot(left, 'next'), null);
  const nearly = { current: { x: 0, y: 0, w: 10, h: 8 } };
  assert.deepEqual(findSpot(nearly, 'notes'), { x: 10, y: 0, w: 2, h: 4 });
  assert.equal(findSpot({ current: { x: 0, y: 0, w: 12, h: 8 } }, 'next'), null);
});

test('store keeps saved layouts: trimmed unique names, capped, cells normalized; round-trips', () => {
  const s = memory();
  const store = {
    cells: { notes: { x: 0, y: 0, w: 12, h: 8 } },
    saved: [
      { name: '  Talk  ', cells: { current: { x: 0, y: 0, w: 12, h: 8 } } },
      { name: 'Talk', cells: {} },
      { name: '', cells: {} },
      { name: 5 },
      { name: 'Bad', cells: 'nope' },
    ],
  };
  saveStore(store, s);
  const back = loadStore(s);
  assert.deepEqual(back.cells, { notes: { x: 0, y: 0, w: 12, h: 8 } });
  assert.deepEqual(back.saved, [{ name: 'Talk', cells: { current: { x: 0, y: 0, w: 12, h: 8 } } }, { name: 'Bad', cells: defaultCells() }]);
  const many = { saved: Array.from({ length: 30 }, (_, i) => ({ name: `L${i}`, cells: {} })) };
  assert.equal(normalizeStore(many).saved.length, 20);
});

test('invalid JSON or unavailable storage never throws and gives defaults', () => {
  assert.deepEqual(loadStore(memory({ [LAYOUT_KEY]: '{oops' })), normalizeStore(null));
  assert.deepEqual(loadStore(memory()), normalizeStore(null));
  const bad = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } };
  assert.deepEqual(loadStore(bad), normalizeStore(null));
  assert.doesNotThrow(() => saveStore(normalizeStore(null), bad));
  assert.doesNotThrow(() => saveStore(normalizeStore(null), {}));
});
