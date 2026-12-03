import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../shortcuts.js', import.meta.url), 'utf8');
const { SHORTCUTS_KEY, defaultShortcuts, normalizeShortcuts, initShortcuts } =
  await import(`data:text/javascript,${encodeURIComponent(source)}`);
const presenterSource = (await readFile(new URL('../presenter.js', import.meta.url), 'utf8')).replace(/^import .*;\n/gm, '');
const defaults = { previous: '', next: '', first: '', last: '', toggle_blank: 'b', toggle_freeze: 'f' };
const memory = (data = {}) => ({ writes: 0, getItem: key => data[key] ?? null, setItem(key, value) { this.writes++; data[key] = value; } });

function settings(storage) {
  const labels = ['Previous', 'Next', 'First', 'Last', 'Black screen', 'Freeze slide'];
  const selects = Object.fromEntries(Object.keys(defaults).map((action, i) => [action, {
    dataset: { action }, labels: [{ textContent: labels[i] }],
  }]));
  const reset = {}, status = {};
  const root = {
    querySelectorAll: selector => selector === 'select[data-action]' ? Object.values(selects) : [],
    querySelector: selector => ({ '#shortcut-reset': reset, '[role="status"]': status })[selector],
  };
  return { root, selects, reset, status, lookup: initShortcuts(root, storage), change(action, key) {
    selects[action].value = key;
    selects[action].onchange();
  } };
}

test('defaults are fresh; corrupt, incomplete, duplicate, or noncanonical maps fall back', () => {
  const first = defaultShortcuts();
  assert.deepEqual(first, defaults);
  first.next = 'n';
  assert.deepEqual(defaultShortcuts(), defaults);
  assert.deepEqual(normalizeShortcuts({ ...first, extra: true }), first);
  for (const invalid of [null, [], {}, Object.create(first), ...['B', 'ab', 'é', 'x\n', 1, null, 'b'].map(next => ({ ...first, next }))]) {
    assert.deepEqual(normalizeShortcuts(invalid), defaults);
  }
  for (const stored of [undefined, '{oops', JSON.stringify({ ...first, next: 'b' })]) {
    assert.equal(settings(memory({ [SHORTCUTS_KEY]: stored })).lookup('B'), 'toggle_blank');
  }
});

test('changes persist canonical bindings; conflicts restore selection; reset only affects shortcuts', () => {
  const layout = 'pdf-presenter-next.presenter-layout.v1';
  const storage = memory({ [layout]: 'unchanged' });
  const ui = settings(storage);
  assert.equal(ui.selects.next.value, '');
  assert.deepEqual([...ui.selects.next.innerHTML.matchAll(/<option value="(.*?)">(.*?)<\/option>/g)].map(m => m[2]),
    ['None', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789']);
  assert.equal(ui.lookup('b'), 'toggle_blank');
  assert.equal(ui.lookup('B'), 'toggle_blank');
  ui.change('toggle_blank', 'x');
  ui.change('next', '7');
  ui.change('next', 'x');
  assert.equal(ui.selects.next.value, '7');
  assert.match(ui.status.textContent, /Black screen/);
  assert.equal(storage.writes, 2);
  for (const [action, keys] of Object.entries({ previous: ['ArrowLeft', 'PageUp'], next: ['ArrowRight', 'PageDown', ' ', '7'], first: ['Home'], last: ['End'], toggle_blank: ['x', 'X'] })) {
    for (const key of keys) assert.equal(ui.lookup(key), action);
  }
  for (const key of ['b', 'B', 'KeyX', 'Digit7', 'constructor', '']) assert.equal(ui.lookup(key), null);
  assert.deepEqual(JSON.parse(storage.getItem(SHORTCUTS_KEY)), { ...defaults, next: '7', toggle_blank: 'x' });
  const reopened = settings(storage);
  assert.equal(reopened.selects.next.value, '7');
  assert.equal(reopened.lookup('X'), 'toggle_blank');
  reopened.change('toggle_freeze', '');
  assert.equal(reopened.lookup('F'), null);
  reopened.reset.onclick();
  assert.equal(reopened.status.textContent, 'Shortcuts reset.');
  assert.equal(reopened.selects.next.value, '');
  assert.equal(reopened.lookup('F'), 'toggle_freeze');
  assert.deepEqual(JSON.parse(storage.getItem(SHORTCUTS_KEY)), defaults);
  assert.equal(storage.getItem(layout), 'unchanged');
});

test('unavailable storage and throwing localStorage getter leave edits and reset usable', () => {
  function fail() { throw new Error('Storage unavailable'); }
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: fail });
  try {
    for (const storage of [undefined, { getItem: fail, setItem: fail }]) {
      const ui = settings(storage);
      assert.equal(ui.lookup('B'), 'toggle_blank');
      ui.change('toggle_blank', '7');
      assert.equal(ui.lookup('7'), 'toggle_blank');
      ui.reset.onclick();
      assert.equal(ui.lookup('7'), null);
      assert.equal(ui.lookup('B'), 'toggle_blank');
    }
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  }
});

function loadedPresenter() {
  const settingsUi = settings(memory({ [SHORTCUTS_KEY]: JSON.stringify({ ...defaults, next: 'n', first: '1', last: '9', toggle_blank: 'x', toggle_freeze: 'y' }) }));
  const elements = new Map([['shortcut-settings', settingsUi.root]]), calls = [];
  let keydown, refresh;
  vm.runInNewContext(presenterSource, {
    navigator: { platform: 'Linux' },
    document: { getElementById(id) {
      if (!elements.has(id)) elements.set(id, { style: {}, dataset: {}, setAttribute() {}, addEventListener() {} });
      return elements.get(id);
    }, querySelectorAll: () => [] },
    window: { addEventListener(name, handler) { if (name === 'keydown') keydown = handler; } },
    call: async (name, args) => { if (name === 'dispatch') calls.push({ ...args.intent }); },
    subscribe: async () => {}, createImageSlot: () => () => {},
    createRefresh(_, render) {
      return refresh = async () => render({ deck_id: 1, page: 2, page_count: 9, time_status: 'normal' });
    },
    initShortcuts(root) { assert.equal(root, settingsUi.root); return settingsUi.lookup; },
    initLayoutEditor() {}, initNotesFit: () => () => {}, initTimingWarnings() {}, dialogControls: () => ({}), setText() {}, fmt() {}, renderStatus() {},
    initSlideTarget: () => () => {}, initPdfNavigation: () => () => {}, setInterval() {},
  });
  return { calls, refresh, key(key, { focused, ...options } = {}) {
    let prevented = 0;
    keydown({ key, target: { closest: selector => selector.split(', ').includes(focused) },
      preventDefault() { prevented++; }, ...options });
    return prevented;
  } };
}

test('presenter leaves editing, settings activation, composition, and modifier chords alone', async () => {
  const ui = loadedPresenter();
  await ui.refresh();
  for (const focused of ['input', 'textarea', 'select', '[contenteditable]', '#layout-editor', '#layout-toggle', '#shortcut-settings']) {
    assert.equal(ui.key('x', { focused }), 0);
  }
  for (const key of ['Enter', ' ']) assert.equal(ui.key(key, { focused: '#shortcut-settings' }), 0);
  assert.equal(ui.key(' ', { focused: 'button' }), 0);
  for (const flag of ['isComposing', 'ctrlKey', 'metaKey', 'altKey', 'defaultPrevented']) {
    assert.equal(ui.key('x', { [flag]: true }), 0);
  }
  assert.equal(ui.key('1', { shiftKey: true }), 0);
  assert.equal(ui.key('PageDown', { shiftKey: true }), 0);
  assert.deepEqual(ui.calls, []);
});

test('presenter consumes matches once and repeats navigation, not remapped toggles', async () => {
  const ui = loadedPresenter();
  await ui.refresh();
  for (const [key, flags] of [['X', { shiftKey: true }], ['X', { shiftKey: true, repeat: true }],
    ['y'], ['y', { repeat: true }], ['n'], ['n', { repeat: true }], ['1'], ['9', { repeat: true }], ['PageUp'], ['PageDown']]) {
    assert.equal(ui.key(key, flags), 1);
  }
  assert.equal(ui.key('b'), 0);
  assert.deepEqual(ui.calls, [
    { type: 'toggle_blank' }, { type: 'toggle_freeze' }, { type: 'next' }, { type: 'next' },
    { type: 'jump', page: 1 }, { type: 'jump', page: 9 }, { type: 'previous' }, { type: 'next' },
  ]);
});
