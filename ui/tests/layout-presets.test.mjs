import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../layout-presets.js', import.meta.url), 'utf8');
const { PRESET_PLACEMENT } = await import(`data:text/javascript,${encodeURIComponent(source)}`);

const expected = {
  standard: {
    'status-band': ['audience', 'position', 'time', 'timing'],
    workspace: ['current', 'next', 'notes', 'rail'],
    'focus-rail': [],
  },
  focus: {
    'status-band': ['position', 'time'],
    workspace: ['rail', 'notes'],
    'focus-rail': ['current', 'next', 'timing', 'audience'],
  },
};

test('built-in presets place every widget and fixed slot once in exact order', () => {
  assert.deepEqual(PRESET_PLACEMENT, expected);
  for (const placement of Object.values(PRESET_PLACEMENT)) {
    const keys = Object.values(placement).flat();
    assert.equal(new Set(keys).size, keys.length);
    assert.deepEqual([...keys].sort(), ['audience', 'current', 'next', 'notes', 'position', 'rail', 'time', 'timing']);
  }
});
