import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = (await readFile(new URL('../presenter.js', import.meta.url), 'utf8')).replace(/^import .*;\r?\n/gm, '');
function presenter(platform, invoke) {
  const elements = new Map(), calls = [], handlers = {};
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', dataset: {}, setAttribute() {}, click() { return this.onclick(); },
      addEventListener(name, fn) { this[`on${name}`] = fn; },
      showModal() { this.open = true; },
      close(value) { this.open = false; this.returnValue = value; this.onclose(); },
    });
    return elements.get(id);
  };
  vm.runInNewContext(source, {
    document: { getElementById: element, querySelectorAll: () => [] }, navigator: { platform },
    window: { addEventListener: (name, handler) => { handlers[name] = handler; } },
    dialogControls: () => ({}), fmt() {}, setText: (id, text) => { element(id).textContent = text; },
    call: async (name, args) => { calls.push(name); return invoke?.(name, args); }, subscribe: () => Promise.resolve(),
    createImageSlot: () => () => {}, createRefresh: (_, render) => async () => render({ deck_id: 1, page: 7 }),
    initLayoutEditor() {}, initNotesFit: () => () => {}, initTimingWarnings() {}, renderStatus() {}, setInterval() {}, console,
    initShortcuts: () => () => null,
    initSlideTarget: () => () => {},
    initPdfNavigation: () => () => {},
  });
  return { calls, element, key(options = {}) {
    const event = { key: 'o', target: { closest: () => true }, preventDefault() { this.prevented = true; }, ...options };
    handlers.keydown(event);
    return event;
  } };
}

test('native open shortcut uses platform modifier even when typing or no deck is loaded', () => {
  for (const [platform, modifier, other] of [['MacIntel', 'metaKey', 'ctrlKey'], ['Linux x86_64', 'ctrlKey', 'metaKey']]) {
    const ui = presenter(platform);
    assert.equal(ui.key({ [modifier]: true }).prevented, true);
    assert.deepEqual(ui.calls, ['open_pdf']);
    ui.key({ [other]: true });
    ui.key({ [modifier]: true, repeat: true });
    ui.key({ [modifier]: true, altKey: true });
    ui.key({ [modifier]: true, shiftKey: true });
    ui.key({ [modifier]: true, defaultPrevented: true });
    ui.key({ [modifier]: true, [other]: true });
    assert.equal(ui.key({ key: 'ArrowRight' }).prevented, undefined);
    assert.equal(ui.key().prevented, undefined);
    assert.deepEqual(ui.calls, ['open_pdf']);
  }
});

test('open shortcut confirms unsaved drafts before opening a file', async () => {
  const ui = presenter('MacIntel');
  await new Promise(setImmediate);
  ui.element('notes').value = 'Keep this draft';
  ui.element('notes').oninput();
  ui.key({ metaKey: true });
  const discard = ui.element('discard-dialog');
  assert.equal(discard.open, true);
  assert.deepEqual(ui.calls, []);
  discard.close('cancel');
  await Promise.resolve();
  assert.deepEqual(ui.calls, []);
  assert.equal(ui.element('notes').value, 'Keep this draft');
  const opening = ui.element('open').click();
  discard.close('discard');
  await opening;
  assert.deepEqual(ui.calls, ['open_pdf']);
});

test('imports pin the deck and slide and do not replace unsaved drafts', async () => {
  const imports = [];
  const ui = presenter('MacIntel', (name, args) => {
    if (name === 'import_slide_data') {
      imports.push([args.deckId, args.page, args.kind]);
      return true;
    }
  });
  await new Promise(setImmediate);
  await ui.element('import-notes').click();
  assert.equal(ui.element('note-status').textContent, 'Notes imported');
  ui.element('notes').value = 'Keep this draft';
  ui.element('notes').oninput();
  await ui.element('import-notes').click();
  assert.equal(ui.element('error-title').textContent, 'Notes were not imported');
  await ui.element('import-targets').click();
  assert.deepEqual(imports, [[1, 7, 'notes'], [1, 7, 'slide_targets']]);
  assert.equal(ui.element('notes').value, 'Keep this draft');
  assert.equal(ui.element('target-import-status').textContent, 'Slide targets imported');
});
