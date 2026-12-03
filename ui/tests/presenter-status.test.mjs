import assert from 'node:assert/strict';
import test from 'node:test';
import { renderStatus } from '../presenter-status.js';
import { viewPreference } from '../layout-editor.js';

const state = {
  deck_id: 1, page: 7, next_page: 8, page_count: 24, audience_page: 5,
  audience_visible: true, audience_fullscreen: true, audience_display: 'Display 2', display_count: 2,
  frozen: true, blank: false, elapsed_seconds: 1142, target_seconds: 1200, remaining_seconds: 58,
  slide_seconds: 10, time_status: 'low', timer_paused: true, timer_running: false,
};

test('shows the held public page, suppresses the preview on blackout or hidden windows, and preserves timer warnings', () => {
  const nodes = new Map(), frames = [];
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { dataset: {}, setAttribute() {} });
    return nodes.get(id);
  };
  const image = (deck, page) => frames.push([deck, page]);
  const prior = globalThis.document;
  globalThis.document = { getElementById: element };
  try {
    renderStatus(state, image);
    assert.equal(element('audience-headline').textContent, 'Slide 5 held · you are on 7');
    assert.equal(element('timer-compact').textContent, '00:58 · One minute or less · Paused');
    assert.equal(element('pause').textContent, 'Resume timer');
    assert.equal(element('elapsed').textContent, '19:02');
    assert.equal(element('remaining').textContent, '00:58');
    assert.equal(element('slide-time').textContent, '00:10');
    renderStatus({ ...state, blank: true, audience_page: null }, image);
    assert.equal(element('output').textContent, 'Black');
    assert.equal(element('audience-placeholder').hidden, true);
    renderStatus({ ...state, audience_visible: false, display_count: 1, elapsed_seconds: 1260, remaining_seconds: -60, time_status: 'over' }, image);
    assert.equal(element('audience-window-status').textContent, 'Window hidden');
    assert.equal(element('audience-placeholder').hidden, false);
    assert.equal(element('audience-swap').disabled, true);
    assert.equal(element('time-left').textContent, '−01:00');
    assert.equal(element('time-progress').value, 1200);
    assert.deepEqual(frames, [[1, 5], [1, null], [1, null]]);
  } finally { if (prior === undefined) delete globalThis.document; else globalThis.document = prior; }
});

test('migrates existing layouts and ignores the retired timer placement', () => {
  assert.deepEqual(viewPreference(null, 'custom'), { preset: 'custom', audience: 'popup' });
  assert.deepEqual(viewPreference({ preset: 'focus', audience: 'pinned', timer: 'pinned' }), { preset: 'focus', audience: 'pinned' });
});
