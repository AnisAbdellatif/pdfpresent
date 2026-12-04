import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = (await readFile(new URL('../presenter.js', import.meta.url), 'utf8')).replace(/^import .*;\r?\n/gm, '');
const shortcutsSource = await readFile(new URL('../shortcuts.js', import.meta.url), 'utf8');
const { defaultShortcuts, fileShortcutLabel, comboFromEvent } = await import(`data:text/javascript,${encodeURIComponent(shortcutsSource)}`);
function presenter(platform, invoke, initial = {}) {
  const elements = new Map(), calls = [], argsByCall = [], handlers = {}, events = {};
  let currentState = { deck_id: 1, page: 7, ...initial }, renderState;
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      dataset: { window: ({ 'audience-toggle': 'toggle', 'audience-show-black': 'show_black', 'audience-fullscreen': 'fullscreen', 'audience-swap': 'swap' })[id] },
      value: '', setAttribute() {}, removeAttribute() {}, click() { return this.onclick(); },
      addEventListener(name, fn) { this[`on${name}`] = fn; },
      showModal() { this.open = true; },
      close(value) { this.open = false; this.returnValue = value; this.onclose?.(); },
    });
    return elements.get(id);
  };
  vm.runInNewContext(source, {
    document: { getElementById: element, querySelectorAll: selector => selector === '[data-window]' ? [element('audience-toggle'), element('audience-show-black'), element('audience-fullscreen'), element('audience-swap')] : selector === 'dialog[open]' ? [...elements.values()].filter(e => e.open) : [], querySelector: () => [...elements.values()].find(e => e.open) }, navigator: { platform },
    window: { addEventListener: (name, handler) => { handlers[name] = handler; } },
    dialogControls: () => ({}), fmt() {}, setText: (id, text) => { element(id).textContent = text; },
    call: async (name, args) => { if (name === 'recent_files') return []; calls.push(name); argsByCall.push(args); return invoke?.(name, args); },
    subscribe: (handler, event = 'presentation-changed') => { events[event] = handler; return Promise.resolve(); },
    createImageSlot: () => () => {}, createRefresh: (_, render) => { renderState = render; return async () => render(currentState); },
    initLayoutEditor() {}, initUpdates() {}, initNotesFit: () => () => {}, initTimingWarnings() {}, renderStatus() {}, renderDisplays() {}, setInterval() {}, console,
    fileShortcutLabel,
    initShortcuts: (_, storage, mac, keys, changed) => {
      const bindings = { ...defaultShortcuts(mac), ...initial.bindings };
      changed(bindings);
      return event => ['open', 'save_project'].find(action => bindings[action] === comboFromEvent({ code: '', ...event })) ?? null;
    },
    initSlideTarget: () => () => {},
    initPdfNavigation: () => () => {},
  });
  return { calls, argsByCall, element, events, state(update) { currentState = { ...currentState, ...update }; renderState(currentState); }, key(options = {}) {
    const event = { key: 'o', target: { closest: () => true }, preventDefault() { this.prevented = true; }, ...options };
    handlers.keydown(event);
    return event;
  } };
}

test('stage choices dispatch one deck-scoped output mode and black works without a deck', async () => {
  const dispatches = [];
  const ui = presenter('Linux', (name, args) => { if (name === 'dispatch') dispatches.push(args); });
  await tick();
  for (const [id, mode] of [['freeze', 'frozen'], ['blank', 'black'], ['live', 'live']]) {
    await ui.element(id).click();
    assert.deepEqual(JSON.parse(JSON.stringify(dispatches.at(-1))), { intent: { type: 'set_output_mode', mode }, deckId: 1 });
  }
  assert.equal(dispatches.length, 3);
  ui.state({ deck_id: null, page: null });
  await ui.element('blank').click();
  assert.deepEqual(JSON.parse(JSON.stringify(dispatches.at(-1))), { intent: { type: 'set_output_mode', mode: 'black' } });
});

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

test('project save shortcut works while editing notes with the platform modifier', async () => {
  for (const [platform, modifier, other, label] of [
    ['MacIntel', 'metaKey', 'ctrlKey', '⌘S'],
    ['Win32', 'ctrlKey', 'metaKey', 'Ctrl+S'],
    ['Linux', 'ctrlKey', 'metaKey', 'Ctrl+S'],
  ]) {
    const ui = presenter(platform);
    await tick();
    assert.equal(ui.element('save-shortcut').textContent, label);
    const key = { key: 's', [modifier]: true };
    ui.key({ key: 's', [other]: true });
    ui.key({ ...key, repeat: true });
    ui.key({ ...key, shiftKey: true });
    ui.key({ ...key, isComposing: true });
    assert.deepEqual(ui.calls, []);
    draft(ui, 'draft');
    assert.equal(ui.key(key).prevented, true);
    assert.deepEqual(ui.calls, ['save_project']);
  }
});

test('presenter uses the remapped file shortcut and hides a disabled shortcut', async () => {
  const ui = presenter('MacIntel', undefined, { bindings: { open: '', save_project: 'Meta+J' } });
  await tick();
  assert.equal(ui.element('open-shortcut').hidden, true);
  assert.equal(ui.element('save-shortcut').textContent, '⌘J');
  ui.key({ key: 'o', metaKey: true });
  ui.key({ key: 's', metaKey: true });
  assert.deepEqual(ui.calls, []);
  assert.equal(ui.key({ key: 'j', metaKey: true }).prevented, true);
  assert.deepEqual(ui.calls, ['save_project']);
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

test('display selection survives refresh and is sent only on show; preflight blocks concurrent show', async () => {
  let release;
  const ui = presenter('Linux', name => name === 'audience_window' ? new Promise(resolve => { release = resolve; }) : undefined,
    { audience_visible: false });
  await tick();
  ui.element('audience-display').value = 'physical-descriptor';
  const first = ui.element('audience-show-black').click();
  assert.equal(ui.element('audience-show-black').disabled, true);
  await ui.element('audience-show-black').click();
  assert.deepEqual(ui.calls, ['audience_window']);
  assert.equal(JSON.stringify(ui.argsByCall[0]), JSON.stringify({ action: 'show_black', displayId: 'physical-descriptor' }));
  release();
  await first;
  assert.equal(ui.element('audience-show-black').disabled, false);
});

const tick = () => new Promise(setImmediate);
function draft(ui, text) {
  ui.element('notes').value = text;
  ui.element('notes').oninput();
}

test('project save sends all deck drafts and retains edits typed during saving', async () => {
  let finish, payload;
  const ui = presenter('MacIntel', (name, args) => {
    if (name === 'save_project') { payload = args; return new Promise(resolve => { finish = resolve; }); }
  }, { is_project: true });
  await tick();
  draft(ui, 'slide seven');
  ui.state({ page: 8 });
  draft(ui, 'slide eight');
  const save = ui.element('save-project').click();
  assert.equal(JSON.stringify(payload), JSON.stringify({ deckId: 1, drafts: { 7: 'slide seven', 8: 'slide eight' } }));
  assert.equal(ui.element('save-note').disabled, true);
  assert.equal(ui.element('import-notes').disabled, true);
  assert.equal(ui.element('import-targets').disabled, true);
  await ui.element('save-note').click();
  await ui.element('import-targets').click();
  await ui.element('open').click();
  await ui.events['presentation-close-requested']();
  assert.deepEqual(ui.calls, ['save_project']);
  assert.notEqual(ui.element('discard-dialog').open, true);
  draft(ui, 'new edit');
  finish(true);
  await save;
  assert.equal(ui.element('project-status').textContent, 'Project saved');
  assert.equal(ui.element('note-status').textContent, 'Unsaved draft');
  const open = ui.element('open').click();
  assert.match(ui.element('discard-detail').textContent, /slide 8/);
  assert.doesNotMatch(ui.element('discard-detail').textContent, /7/);
  ui.element('discard-dialog').close('cancel');
  await open;
  assert.equal(ui.element('notes').value, 'new edit');
});

test('project cancellation and errors retain drafts; PDF export never clears source drafts', async () => {
  for (const result of ['cancel', 'error', 'export']) {
    const ui = presenter('Linux', name => {
      if (name !== 'save_project') return;
      if (result === 'error') throw new Error('disk full');
      return result === 'export';
    }, { is_project: result !== 'export' });
    await tick();
    draft(ui, 'keep');
    await ui.element('save-project').click();
    assert.equal(ui.element('notes').value, 'keep');
    assert.equal(ui.element('save-project').disabled, false);
    if (result === 'error') assert.equal(ui.element('error-title').textContent, 'Project was not saved');
    if (result === 'export') assert.match(ui.element('project-status').textContent, /source PDF notes unchanged/);
    const open = ui.element('open').click();
    assert.equal(ui.element('discard-dialog').open, true);
    ui.element('discard-dialog').close('cancel');
    await open;
  }
});

test('successful loaded-project save clears only saved drafts and note saves are staged', async () => {
  const ui = presenter('MacIntel', name => name === 'save_project' ? true : undefined, { is_project: true });
  await tick();
  draft(ui, 'saved draft');
  await ui.element('save-project').click();
  await ui.element('open').click();
  assert.deepEqual(ui.calls, ['save_project', 'open_pdf']);
  draft(ui, 'staged');
  await ui.element('save-note').click();
  assert.match(ui.element('note-status').textContent, /Staged in project/);
});

test('open and close guard prepared project changes without frontend drafts', async () => {
  const ui = presenter('MacIntel', undefined, { is_project: true, project_dirty: true });
  await tick();
  const open = ui.element('open').click();
  assert.match(ui.element('discard-detail').textContent, /project notes and slide targets/);
  await ui.events['presentation-close-requested']();
  assert.deepEqual(ui.calls, []);
  ui.element('discard-dialog').close('cancel');
  await open;
  const close = ui.events['presentation-close-requested']();
  assert.equal(ui.element('discard-title').textContent, 'Discard changes and close?');
  await ui.events['presentation-close-requested']();
  ui.element('discard-dialog').close('cancel');
  await close;
  assert.deepEqual(ui.calls, []);
  const confirmed = ui.events['presentation-close-requested']();
  ui.element('discard-dialog').close('discard');
  await confirmed;
  assert.deepEqual(ui.calls, ['exit_presenter']);
});

test('project saving is unavailable without a deck', async () => {
  const ui = presenter('Linux', undefined, { page: null, deck_id: null });
  await tick();
  assert.equal(ui.element('save-project').disabled, true);
  await ui.element('save-project').click();
  assert.deepEqual(ui.calls, []);
});

test('close guards drafts, closes other dialogs, and exits immediately when clean', async () => {
  const ui = presenter('Linux');
  await tick();
  draft(ui, 'keep');
  ui.element('layout-editor').open = true;
  const close = ui.events['presentation-close-requested']();
  assert.match(ui.element('discard-detail').textContent, /slide 7/);
  assert.equal(ui.element('layout-editor').open, false);
  ui.element('discard-dialog').close('cancel');
  await close;
  assert.deepEqual(ui.calls, []);
  const clean = presenter('Linux');
  await tick();
  await clean.events['presentation-close-requested']();
  assert.deepEqual(clean.calls, ['exit_presenter']);
});

test('close requested while busy runs once the work finishes', async () => {
  let finish;
  const ui = presenter('Linux', name => name === 'save_project' ? new Promise(r => { finish = r; }) : undefined);
  await tick();
  const saving = ui.element('save-project').click();
  await ui.events['presentation-close-requested']();
  assert.deepEqual(ui.calls, ['save_project']);
  finish(false);
  await saving;
  await tick();
  assert.deepEqual(ui.calls, ['save_project', 'exit_presenter']);
});
