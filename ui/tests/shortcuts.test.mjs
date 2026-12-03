import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../shortcuts.js', import.meta.url), 'utf8');
const { SHORTCUTS_KEY, defaultShortcuts, normalizeShortcuts, initShortcuts, comboFromEvent, formatCombo, fileShortcutLabel } =
  await import(`data:text/javascript,${encodeURIComponent(source)}`);
const presenterSource = (await readFile(new URL('../presenter.js', import.meta.url), 'utf8')).replace(/^import .*;\r?\n/gm, '');
const defaults = {
  previous: '', next: '', first: '', last: '', toggle_blank: 'B', toggle_freeze: 'F', open: 'Ctrl+O', save_project: 'Ctrl+S',
  back: '', overview: '', outline: '', toggle_timer: '', reset_timer: '', audience_toggle: '', audience_fullscreen: '', audience_swap: '',
};
const memory = (data = {}) => ({ writes: 0, getItem: key => data[key] ?? null, setItem(key, value) { this.writes++; data[key] = value; } });
const ev = (key, flags = {}) => ({ key, code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^\d$/.test(key) ? `Digit${key}` : key, ...flags,
  prevented: 0, preventDefault() { this.prevented++; }, stopImmediatePropagation() {} });

function settings(storage, mac = false) {
  const rows = {}, status = {}, reset = {};
  const element = () => ({ innerHTML: '', textContent: '', setAttribute(k, v) { this[k] = String(v); } });
  const grid = {
    set innerHTML(html) {
      for (const [, action] of html.matchAll(/class="shortcut" data-action="(\w+)"/g)) {
        const binding = element(), button = element(), classes = new Set();
        rows[action] = { dataset: { action }, binding, button, classList: { toggle: (c, on) => on ? classes.add(c) : classes.delete(c) },
          querySelector: s => (s === '.binding' ? binding : button) };
      }
    },
    querySelectorAll: () => Object.values(rows),
  };
  const root = { querySelector: s => ({ '.shortcut-grid': grid, '[role="status"]': status, '#shortcut-reset': reset })[s] };
  let capture;
  const lookup = initShortcuts(root, storage, mac, { addEventListener: (name, handler) => { capture = handler; } });
  return { rows, status, reset, lookup, shown: action => rows[action].binding.innerHTML.replace(/<[^>]+>/g, ' ').trim().replace(/\s+/g, ' '),
    press(key, flags) { const e = ev(key, flags); capture(e); return e; },
    edit(action) { rows[action].button.onclick(); } };
}

test('defaults are fresh; corrupt, duplicate, built-in or reserved maps fall back; v1 letters migrate', () => {
  const first = defaultShortcuts();
  assert.deepEqual(first, defaults);
  first.next = 'N';
  assert.deepEqual(defaultShortcuts(), defaults);
  assert.deepEqual(normalizeShortcuts({ ...first, extra: true }), first);
  assert.deepEqual(normalizeShortcuts({ ...defaults, next: 'n', toggle_blank: 'b', toggle_freeze: 'f' }), { ...defaults, next: 'N' });
  assert.deepEqual(normalizeShortcuts({ ...defaults, next: 'Ctrl+Shift+N' }), { ...defaults, next: 'Ctrl+Shift+N' });
  for (const next of ['Shift+Ctrl+N', 'Ctrl+', 'Ctrl', 'ArrowLeft', 'Space', 'Escape', 'a b', 1, null]) {
    assert.deepEqual(normalizeShortcuts({ ...first, next }), defaults, String(next));
  }
  // One bad stored value resets only its own action; a duplicate falls back to that action's default.
  assert.deepEqual(normalizeShortcuts({ ...first, next: 'N', toggle_blank: 'N', toggle_freeze: 7 }), { ...defaults, next: 'N', toggle_blank: 'B' });
  assert.deepEqual(normalizeShortcuts({ ...defaults, next: 'B' }), { ...defaults, next: 'B', toggle_blank: '' });
  for (const invalid of [null, [], {}, Object.create(first)]) assert.deepEqual(normalizeShortcuts(invalid), defaults);
  for (const stored of [undefined, '{oops']) assert.equal(settings(memory({ [SHORTCUTS_KEY]: stored })).lookup(ev('b')), 'toggle_blank');
});

test('file shortcuts: defaults per platform; legacy letters and missing actions migrate', () => {
  assert.deepEqual([defaults.open, defaultShortcuts(true).open, defaultShortcuts(true).save_project], ['Ctrl+O', 'Meta+O', 'Meta+S']);
  const legacy = { previous: '', next: '', first: '', last: '', toggle_blank: 'b', toggle_freeze: 'f' };
  assert.deepEqual(normalizeShortcuts(legacy), defaults);
  assert.deepEqual(normalizeShortcuts({ ...defaults, open: 'p', save_project: '' }, true), { ...defaultShortcuts(true), open: 'Meta+P', save_project: '' });
  assert.equal(fileShortcutLabel('Meta+O', true), '⌘O');
  assert.equal(fileShortcutLabel('Ctrl+S', false), 'Ctrl+S');
  assert.equal(fileShortcutLabel('', false), '');
});

test('combos are canonical: modifiers ordered, Alt letters by physical key, lone modifiers ignored', () => {
  assert.equal(comboFromEvent(ev('n', { ctrlKey: true, shiftKey: true })), 'Ctrl+Shift+N');
  assert.equal(comboFromEvent({ key: '∫', code: 'KeyB', altKey: true }), 'Alt+B');
  assert.equal(comboFromEvent(ev(' ')), 'Space');
  assert.equal(comboFromEvent(ev('F5', { metaKey: true })), 'Meta+F5');
  assert.equal(comboFromEvent(ev('Shift', { shiftKey: true })), null);
  assert.deepEqual(formatCombo('Ctrl+Shift+ArrowUp', true), ['⌃', '⇧', '↑']);
  assert.deepEqual(formatCombo('Ctrl+Meta+N', false), ['Ctrl', 'Win', 'N']);
});

test('Edit captures a combo; Esc cancels, Backspace clears, built-ins and conflicts are refused', () => {
  const storage = memory({ layout: 'unchanged' });
  const ui = settings(storage);
  assert.equal(ui.shown('next'), 'None');
  assert.equal(ui.shown('toggle_blank'), 'B');
  ui.edit('next');
  assert.equal(ui.rows.next.button.textContent, 'Cancel');
  assert.equal(ui.press('Control', { ctrlKey: true }).prevented, 1);
  ui.press('ArrowRight');
  assert.match(ui.status.textContent, /built in/);
  ui.press('b');
  assert.match(ui.status.textContent, /Black screen/);
  assert.equal(storage.writes, 0);
  ui.press('n', { ctrlKey: true, shiftKey: true });
  assert.equal(ui.shown('next'), 'Ctrl Shift N');
  assert.equal(ui.rows.next.button.textContent, 'Edit');
  assert.equal(ui.lookup(ev('n', { ctrlKey: true, shiftKey: true })), 'next');
  assert.equal(ui.lookup(ev('n')), null);
  assert.equal(ui.press('x').prevented, 0, 'keys pass through when not capturing');
  ui.edit('toggle_blank');
  ui.press('Escape');
  assert.equal(ui.lookup(ev('b')), 'toggle_blank');
  ui.edit('toggle_freeze');
  ui.press('Backspace');
  assert.equal(ui.shown('toggle_freeze'), 'None');
  assert.equal(ui.lookup(ev('f')), null);
  ui.edit('first');
  ui.rows.first.button.onblur();
  assert.equal(ui.press('1').prevented, 0);
  for (const [key, action] of [['ArrowLeft', 'previous'], ['PageUp', 'previous'], ['PageDown', 'next'], [' ', 'next'], ['Home', 'first'], ['End', 'last']]) {
    assert.equal(ui.lookup(ev(key)), action);
  }
  assert.equal(ui.lookup(ev('PageDown', { shiftKey: true })), null);
  assert.deepEqual(JSON.parse(storage.getItem(SHORTCUTS_KEY)), { ...defaults, next: 'Ctrl+Shift+N', toggle_freeze: '' });
  const reopened = settings(storage, true);
  assert.equal(reopened.shown('next'), '⌃ ⇧ N');
  reopened.reset.onclick();
  assert.equal(reopened.status.textContent, 'Shortcuts reset.');
  assert.equal(reopened.lookup(ev('f')), 'toggle_freeze');
  assert.deepEqual(JSON.parse(storage.getItem(SHORTCUTS_KEY)), defaultShortcuts(true));
  assert.equal(storage.getItem('layout'), 'unchanged');
});

test('unavailable storage and throwing localStorage getter leave edits and reset usable', () => {
  function fail() { throw new Error('Storage unavailable'); }
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: fail });
  try {
    for (const storage of [undefined, { getItem: fail, setItem: fail }]) {
      const ui = settings(storage);
      assert.equal(ui.lookup(ev('b')), 'toggle_blank');
      ui.edit('toggle_blank');
      ui.press('7');
      assert.equal(ui.lookup(ev('7')), 'toggle_blank');
      ui.reset.onclick();
      assert.equal(ui.lookup(ev('7')), null);
      assert.equal(ui.lookup(ev('b')), 'toggle_blank');
    }
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
    else delete globalThis.localStorage;
  }
});

function loadedPresenter({ deck = { deck_id: 1, page: 2, page_count: 9, time_status: 'normal' }, extra = {}, bindings = { next: 'N', first: '1', last: '9', toggle_blank: 'X', toggle_freeze: 'Ctrl+Y' }, elements: preset = {} } = {}) {
  const settingsUi = settings(memory({ [SHORTCUTS_KEY]: JSON.stringify({ ...defaults, ...bindings }) }));
  const elements = new Map([['shortcut-settings', settingsUi.root], ...Object.entries(preset)]), calls = [], decks = [];
  let keydown, refresh;
  const ctx = vm.createContext({
    navigator: { platform: 'Linux' },
    document: { createElement: () => ({ style: {}, dataset: {}, setAttribute() {}, append() {}, querySelector: () => ({}) }), getElementById(id) {
      if (!elements.has(id)) elements.set(id, { style: {}, dataset: {}, setAttribute() {}, addEventListener() {} });
      return elements.get(id);
    }, querySelectorAll: () => [] },
    window: { addEventListener(name, handler) { if (name === 'keydown') keydown = handler; } },
    call: async (name, args) => { if (name === 'dispatch') { calls.push({ ...args.intent }); decks.push(args.deckId); } },
    subscribe: async () => {}, createImageSlot: () => () => {},
    createRefresh(_, render) {
      return refresh = async () => render(deck);
    },
    initShortcuts(root) { assert.equal(root, settingsUi.root); return settingsUi.lookup; },
    initLayoutEditor() {}, initUpdates() {}, initNotesFit: () => () => {}, initTimingWarnings() {}, dialogControls: () => ({}), setText() {}, fmt() {}, renderStatus() {}, renderDisplays() {},
    initSlideTarget: () => () => {}, initPdfNavigation: () => () => {}, setInterval() {}, ...extra,
  });
  vm.runInContext(presenterSource, ctx);
  return { ctx, calls, decks, elements, refresh, key(key, { focused, ...options } = {}) {
    let prevented = 0;
    keydown({ ...ev(key, options), key, target: { closest: selector => selector.split(', ').includes(focused) },
      preventDefault() { prevented++; } });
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
  for (const flag of ['isComposing', 'ctrlKey', 'metaKey', 'altKey', 'shiftKey', 'defaultPrevented']) {
    assert.equal(ui.key('x', { [flag]: true }), 0);
  }
  assert.equal(ui.key('PageDown', { shiftKey: true }), 0);
  assert.deepEqual(ui.calls, []);
});

test('presenter consumes matches once and repeats navigation, not remapped toggles', async () => {
  const ui = loadedPresenter();
  await ui.refresh();
  for (const [key, flags] of [['x'], ['X', { repeat: true }],
    ['y', { ctrlKey: true }], ['y', { ctrlKey: true, repeat: true }], ['n'], ['n', { repeat: true }], ['1'], ['9', { repeat: true }], ['PageUp'], ['PageDown']]) {
    assert.equal(ui.key(key, flags), 1);
  }
  assert.equal(ui.key('b'), 0);
  assert.deepEqual(ui.calls, [
    { type: 'toggle_blank' }, { type: 'toggle_freeze' }, { type: 'next' }, { type: 'next' },
    { type: 'jump', page: 1 }, { type: 'jump', page: 9 }, { type: 'previous' }, { type: 'next' },
  ]);
});

test('non-Latin layouts: physical letter key names the combo', () => {
  assert.equal(comboFromEvent({ key: 'и', code: 'KeyB' }), 'B');
  assert.equal(comboFromEvent({ key: 'щ', code: 'KeyO', ctrlKey: true }), 'Ctrl+O');
  assert.equal(comboFromEvent({ key: 'b', code: 'KeyB' }), 'B');
  assert.equal(settings(memory()).lookup(ev('и', { code: 'KeyB' })), 'toggle_blank');
});

test('jumps carry the deck id: shortcuts, Go-to field, overview thumbnails', async () => {
  const jump = { valueAsNumber: 5, value: '', blur() {} }, thumbs = [];
  const overview = { open: true, addEventListener() {}, setAttribute() {} };
  const thumbnails = { children: [], append: b => thumbs.push(b), replaceChildren() {}, querySelector: () => null, addEventListener() {} };
  const ui = loadedPresenter({ elements: { jump, overview, thumbnails }, extra: { IntersectionObserver: class { observe() {} disconnect() {} } } });
  await ui.refresh();
  overview.open = false; // shortcuts are inert while the overview is open
  assert.equal(ui.key('1'), 1);
  overview.open = true;
  await jump.onchange();
  thumbs[2].onclick();
  await new Promise(setImmediate);
  assert.deepEqual(ui.calls.map(c => c.page), [1, 5, 3]);
  assert.deepEqual(ui.decks, [1, 1, 1]);
});

test('presentation shortcuts are ignored while opening or closing; file shortcuts are not', async () => {
  const open = { disabled: false, clicks: 0, click() { this.clicks++; } };
  const ui = loadedPresenter({ elements: { open }, bindings: { next: 'N', open: 'Ctrl+O' } });
  await ui.refresh();
  for (const flag of ['opening', 'closing']) {
    vm.runInContext(`${flag} = true`, ui.ctx);
    assert.equal(ui.key('n'), 0, flag);
    assert.equal(ui.key('o', { ctrlKey: true }), 1, flag);
    vm.runInContext(`${flag} = false`, ui.ctx);
  }
  assert.deepEqual(ui.calls, []);
  assert.equal(open.clicks, 2);
  assert.equal(ui.key('n'), 1);
});

test('with no deck loaded a bound audience shortcut clicks its button', async () => {
  const mk = () => ({ disabled: false, clicks: 0, style: {}, dataset: {}, setAttribute() {}, addEventListener() {}, click() { this.clicks++; } });
  const toggle = mk(), swap = Object.assign(mk(), { disabled: true });
  const ui = loadedPresenter({ deck: { deck_id: null, page: null, page_count: 0, time_status: 'normal' },
    bindings: { audience_toggle: 'A', audience_swap: 'S' }, elements: { 'audience-toggle': toggle, 'audience-swap': swap } });
  await ui.refresh();
  assert.equal(ui.key('a'), 1);
  assert.equal(toggle.clicks, 1);
  assert.equal(ui.key('s'), 0);
  assert.equal(swap.clicks, 0);
  assert.equal(ui.key('x'), 0);
});
