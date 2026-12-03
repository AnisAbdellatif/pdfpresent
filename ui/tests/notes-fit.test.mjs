import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../notes-fit.js', import.meta.url), 'utf8');

test('auto-fit uses the largest fitting size, reflows on resize, and restores manual sizing', () => {
  const saved = new Map(), toggle = {}, maxRow = {}, sizeRow = {}, slider = { closest: () => sizeRow };
  let resize;
  const notes = {
    value: 'Notes', clientHeight: 100, clientWidth: 200, scrollWidth: 200, style: {}, classList: { toggle() {} },
    get scrollHeight() { return parseFloat(this.style.fontSize) * this.value.length; },
  };
  const init = vm.runInNewContext(`${source.replace('export ', '')}\ninitNotesFit`, {
    localStorage: { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, String(value)) },
    ResizeObserver: class { constructor(cb) { resize = cb; } observe() {} },
  });
  const limit = { value: '48', min: '12', max: '96', closest: () => maxRow, reportValidity: () => true };
  const fit = init(notes, toggle, [slider], limit);
  assert.equal(toggle.checked, true);
  toggle.onchange();
  assert.equal(notes.style.fontSize, '20px');
  assert.equal(slider.disabled, true);
  assert.deepEqual([maxRow.hidden, sizeRow.hidden], [false, true]);
  notes.clientHeight = 150;
  resize();
  assert.equal(notes.style.fontSize, '30px');
  limit.valueAsNumber = 24;
  limit.onchange();
  assert.equal(notes.style.fontSize, '24px');
  assert.equal(saved.get('pdfpresent.notes-auto-fit.max-font'), '24');
  notes.value = 'x'.repeat(37);
  notes.scrollTop = 42;
  fit();
  assert.equal(notes.style.fontSize, '4px');
  assert.ok(notes.scrollHeight <= notes.clientHeight);
  assert.equal(notes.clientHeight, 150);
  assert.equal(notes.scrollTop, 0);
  assert.equal([...saved.values()][0], 'true');
  toggle.checked = false;
  toggle.onchange();
  assert.equal(notes.style.fontSize, '');
  assert.equal(slider.disabled, false);
  assert.deepEqual([maxRow.hidden, sizeRow.hidden], [true, false]);
  init(notes, toggle, [slider], limit);
  assert.equal(toggle.checked, false);
});
