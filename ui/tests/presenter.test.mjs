import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = (await readFile(new URL('../presenter.js', import.meta.url), 'utf8')).replace(/^import .*;\n/gm, '');
function presenter(platform, confirm = () => true) {
  const elements = new Map(), calls = [], handlers = {};
  const element = id => {
    if (!elements.has(id)) elements.set(id, { value: '', style: {}, setAttribute() {}, click() { return this.onclick(); } });
    return elements.get(id);
  };
  vm.runInNewContext(source, {
    document: { getElementById: element, querySelectorAll: () => [] }, navigator: { platform },
    window: { confirm, addEventListener: (name, handler) => { handlers[name] = handler; } },
    call: async name => { calls.push(name); }, subscribe: () => Promise.resolve(),
    createImageSlot: () => () => {}, createRefresh: () => async () => {}, initLayoutEditor() {}, setInterval() {}, console,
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

test('open shortcut keeps existing unsaved-draft confirmation', () => {
  let prompts = 0;
  const ui = presenter('MacIntel', () => { prompts++; return false; });
  ui.element('notes').value = 'Keep this draft';
  ui.element('notes').oninput();
  ui.key({ metaKey: true });
  assert.equal(prompts, 1);
  assert.deepEqual(ui.calls, []);
  assert.equal(ui.element('notes').value, 'Keep this draft');
});
