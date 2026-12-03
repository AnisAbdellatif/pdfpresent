import assert from 'node:assert/strict';
import test from 'node:test';
import { initTimingWarnings, renderDisplays, renderStatus } from '../presenter-status.js';
import { viewPreference } from '../layout-editor.js';

const state = {
  deck_id: 1, page: 7, next_page: 8, page_count: 24, audience_page: 5,
  audience_visible: true, audience_fullscreen: true, audience_display: 'Display 2', display_count: 2,
  frozen: true, blank: false, elapsed_seconds: 1142, target_seconds: 1200, remaining_seconds: 58,
  slide_seconds: 10, time_status: 'low', timer_paused: true, timer_running: false,
};

test('display choices retain a disconnected explicit selection and distinguish duplicate names', () => {
  const select = { value: 'gone', options: [], replaceChildren(...options) { this.options = options; }, add(option) { this.options.push(option); } };
  const previous = globalThis.document, oldOption = globalThis.Option;
  globalThis.document = { getElementById: () => select };
  globalThis.Option = class { constructor(text, value) { this.text = text; this.value = value; } };
  try {
    const snapshot = { displays: [{ id: 'one', name: 'Panel', width: 1920, height: 1080 }, { id: 'two', name: 'Panel', width: 1920, height: 1080 }] };
    renderDisplays(snapshot);
    const options = select.options;
    renderDisplays(snapshot);
    assert.equal(select.options, options);
    assert.equal(select.value, 'gone');
    assert.match(select.options[2].text, /Panel · 1920×1080 · 2/);
    assert.equal(select.options[3].value, 'gone');
  } finally { globalThis.document = previous; globalThis.Option = oldOption; }
});

test('shows the held public page, suppresses the preview on blackout or hidden windows, and preserves timer warnings', () => {
  const nodes = new Map(), frames = [];
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { dataset: {}, pressed: {}, setAttribute(k, v) { if (k === 'aria-pressed') this.pressed = v; } });
    return nodes.get(id);
  };
  const image = (deck, page) => frames.push([deck, page]);
  const prior = globalThis.document;
  globalThis.document = { getElementById: element };
  try {
    renderStatus(state, image);
    assert.equal(element('audience-headline').textContent, 'Slide 5 held · you are on 7');
    assert.equal(element('timer-compact').textContent, '00:58 · Time running low · Paused');
    assert.equal(element('elapsed').dataset.pace, 'low');
    assert.equal(element('slide-time').dataset.pace, '');
    assert.equal(element('pause').textContent, 'Resume timer');
    assert.equal(element('elapsed').textContent, '19:02');
    assert.equal(element('remaining').textContent, '00:58');
    assert.equal(element('slide-time').textContent, '00:10');
    renderStatus({ ...state, blank: true, audience_page: null }, image);
    assert.equal(element('output').textContent, 'Black');
    assert.equal(element('audience-placeholder').hidden, true);
    renderStatus({ ...state, blank: true, frozen: true }, image);
    assert.equal(element('audience-headline').textContent, 'Black screen · freeze on underneath');
    assert.equal(element('current-cue').textContent, 'Audience sees black · freeze armed');
    assert.equal(element('freeze').pressed, true);
    assert.match(element('audience-detail')?.textContent ?? '', /Choose Live/);
    renderStatus({ ...state, display_awake: 'unavailable' }, image);
    assert.match(element('audience-window-status').textContent, /Display sleep prevention unavailable/);
    renderStatus({ ...state, audience_visible: false, display_awake: 'idle', display_count: 1, elapsed_seconds: 1260, remaining_seconds: -60, time_status: 'over' }, image);
    assert.equal(element('audience-window-status').textContent, 'Window hidden');
    assert.equal(element('audience-placeholder').hidden, false);
    assert.equal(element('audience-swap').disabled, true);
    assert.equal(element('time-left').textContent, '−01:00');
    assert.equal(element('time-progress').value, 1200);
    assert.deepEqual(frames, [[1, 5], [1, null], [1, null], [1, 5], [1, null]]);
  } finally { if (prior === undefined) delete globalThis.document; else globalThis.document = prior; }
});

test('timing warnings persist independently and color exact pacing boundaries', () => {
  const nodes = new Map(), stored = new Map([['pdfpresent.timing-warning.slide', '50']]);
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, { dataset: {}, setAttribute() {}, reportValidity: () => true });
    return nodes.get(id);
  };
  const prior = globalThis.document;
  const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  globalThis.document = { getElementById: element };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, String(value)) },
  });
  try {
    let changed = 0;
    const warnings = initTimingWarnings(() => changed++);
    assert.deepEqual(warnings, { talk: 25, slide: 50 });
    const talk = element('timing-warning-talk');
    talk.valueAsNumber = 20;
    talk.onchange();
    assert.equal(changed, 1);
    assert.deepEqual(initTimingWarnings(() => {}), { talk: 20, slide: 50 });
    for (const [talkLeft, slideLeft, expected, countdown] of [[241, 11, 'on-track', '00:11'], [240, 10, 'low', '00:10'], [0, 0, 'low', '00:00'], [-1, -1, 'over', '−00:01']]) {
      renderStatus({ ...state, remaining_seconds: talkLeft, slide_target_seconds: 20, slide_target_remaining_seconds: slideLeft }, () => {}, warnings);
      assert.equal(element('elapsed').dataset.pace, expected);
      assert.equal(element('slide-time').dataset.pace, expected);
      assert.equal(element('slide-remaining').textContent, countdown);
    }
    assert.equal(element('slide-time-pace').textContent, 'Over target');
    renderStatus(state, () => {}, warnings);
    assert.equal(element('slide-time-pace').textContent, '');
    assert.equal(element('slide-remaining').textContent, '—');
  } finally {
    if (storage) Object.defineProperty(globalThis, 'localStorage', storage);
    else delete globalThis.localStorage;
    if (prior === undefined) delete globalThis.document;
    else globalThis.document = prior;
  }
});

test('migrates existing layouts and ignores the retired timer placement', () => {
  assert.deepEqual(viewPreference(null, 'custom'), { preset: 'custom', audience: 'popup' });
  assert.deepEqual(viewPreference({ preset: 'focus', audience: 'pinned', timer: 'pinned' }), { preset: 'focus', audience: 'pinned' });
});
