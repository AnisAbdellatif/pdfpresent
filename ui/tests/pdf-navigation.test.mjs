import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = (await readFile(new URL('../pdf-navigation.js', import.meta.url), 'utf8')).replace('export ', '');
const flush = () => new Promise(resolve => setImmediate(resolve));
function navigation() {
  const elements = new Map(), requests = [], jumps = [];
  const createElement = () => ({
    textContent: '', disabled: false, children: [],
    append(row) { this.children.push(row); },
    replaceChildren() { this.children = []; this.selectedIndex = -1; },
    setAttribute(name, value) { this[name] = value; },
    set innerHTML(_) { assert.fail('PDF metadata must be rendered as text'); },
  });
  const getElementById = id => {
    if (!elements.has(id)) elements.set(id, createElement());
    return elements.get(id);
  };
  const panel = getElementById('outline'), toggle = getElementById('outline-toggle');
  const list = getElementById('outline-list'), button = getElementById('outline-jump');
  const status = getElementById('outline-status'), label = getElementById('page-label');
  panel.hidden = toggle.disabled = true;
  const init = vm.runInNewContext(`${source}\ninitPdfNavigation`, { document: { createElement, getElementById } });
  const update = init({
    call: (name, args) => new Promise((resolve, reject) => requests.push({ name, args: { ...args }, resolve, reject })),
    jump: (page, deckId) => jumps.push([page, deckId]),
  });
  return { panel, toggle, list, button, status, label, requests, jumps,
    refresh: (deck_id, page, elapsed_seconds = 0) => update({ deck_id, page, elapsed_seconds }),
    select(index) { list.selectedIndex = index; list.onchange(); },
    calls: name => requests.filter(request => request.name === name),
  };
}

test('labels fetch only on navigation, coalesce to the latest pair and ignore errors', async () => {
  const ui = navigation();
  const labels = () => ui.calls('get_page_label');
  ui.refresh(null, null);
  assert.equal(ui.toggle.disabled, true);
  ui.toggle.onclick();
  assert.equal(ui.panel.hidden, true);
  assert.equal(ui.requests.length, 0);

  ui.refresh(1, 1);
  ui.refresh(1, 1, 1);
  assert.equal(labels().length, 1);
  labels()[0].resolve('<b>i</b>');
  await flush();
  assert.equal(ui.label.textContent, '<b>i</b>');
  ui.refresh(1, 2);
  assert.equal(ui.label.textContent, '');
  ui.refresh(1, 3);
  ui.refresh(2, 1);
  ui.refresh(2, 2);
  assert.deepEqual(labels().map(r => r.args), [{ deckId: 1, page: 1 }, { deckId: 1, page: 2 }]);
  labels()[1].resolve('stale');
  await flush();
  assert.equal(ui.label.textContent, '');
  assert.deepEqual(labels()[2].args, { deckId: 2, page: 2 });
  labels()[2].reject('not available');
  await flush();
  ui.refresh(2, 2, 1);
  assert.equal(ui.label.textContent, '');
  assert.equal(labels().length, 3);
  ui.refresh(2, 1);
  labels()[3].resolve(null);
  await flush();
  assert.equal(ui.label.textContent, '');
  ui.refresh(2, 2);
  ui.refresh(2, 1);
  ui.refresh(2, 2);
  labels()[4].resolve('A-3');
  await flush();
  assert.equal(labels().length, 5);
  assert.equal(ui.label.textContent, 'A-3');
  ui.refresh(null, null);
  assert.equal(ui.label.textContent, '');
  assert.equal(labels().length, 5);
});

test('outline loads lazily, uses literal text and jumps by physical page and deck', async () => {
  const ui = navigation();
  const outlines = () => ui.calls('get_outline');
  ui.refresh(4, 1);
  assert.equal(outlines().length, 0);
  assert.equal(ui.toggle.disabled, false);
  ui.toggle.onclick();
  assert.equal(ui.panel.hidden, false);
  assert.equal(ui.toggle['aria-expanded'], 'true');
  assert.equal(ui.list.disabled, true);
  assert.equal(ui.button.disabled, true);
  assert.equal(ui.status.textContent, 'Loading outline…');
  ui.toggle.onclick();
  ui.toggle.onclick();
  assert.equal(outlines().length, 1);
  assert.deepEqual(outlines()[0].args, { deckId: 4 });
  outlines()[0].resolve({ entries: [
    { title: 'Part', page: null, depth: 0 },
    { title: '<script>Recap</script>', page: 2, depth: 1 },
  ], truncated: false });
  await flush();
  assert.equal(ui.list.disabled, false);
  assert.equal(ui.list.children[0].disabled, true);
  assert.equal(ui.list.selectedIndex, 0);
  assert.equal(ui.button.disabled, true);
  assert.equal(ui.list.children[1].disabled, true);
  assert.equal(ui.list.children[2].textContent, '  <script>Recap</script>');
  ui.select(1);
  assert.equal(ui.button.disabled, true);
  ui.button.onclick();
  assert.deepEqual(ui.jumps, []);
  ui.select(2);
  assert.equal(ui.button.disabled, false);
  ui.button.onclick();
  assert.deepEqual(ui.jumps, [[2, 4]]);
  ui.toggle.onclick();
  assert.equal(ui.toggle['aria-expanded'], 'false');
  ui.toggle.onclick();
  assert.equal(outlines().length, 1);
  ui.refresh(5, 1);
  assert.equal(ui.list.children.length, 1);
  assert.equal(ui.button.disabled, true);
  ui.button.onclick();
  assert.deepEqual(ui.jumps, [[2, 4]]);
  assert.deepEqual(outlines()[1].args, { deckId: 5 });
  outlines()[1].resolve({ entries: [], truncated: false });
  await flush();
  assert.equal(ui.status.textContent, 'No local bookmarks');
  assert.equal(ui.list.disabled, true);
});

test('replaced outlines cannot change the panel; current errors retry on reopen', async () => {
  const ui = navigation();
  const outlines = () => ui.calls('get_outline');
  ui.refresh(1, 1);
  ui.toggle.onclick();
  ui.refresh(2, 1);
  ui.refresh(3, 1);
  outlines()[0].resolve({ entries: [{ title: 'Old', page: 1, depth: 0 }], truncated: false });
  outlines()[1].reject('old error');
  await flush();
  assert.equal(ui.list.children.length, 1);
  assert.equal(ui.status.textContent, 'Loading outline…');
  outlines()[2].reject('<b>Read failed</b>');
  await flush();
  assert.equal(ui.status.textContent, '<b>Read failed</b>');
  assert.equal(ui.button.disabled, true);
  ui.refresh(3, 1, 1);
  assert.equal(outlines().length, 3);
  ui.toggle.onclick();
  ui.toggle.onclick();
  assert.equal(outlines().length, 4);
  assert.deepEqual(outlines()[3].args, { deckId: 3 });
  outlines()[3].resolve({ entries: [{ title: 'Web (no local destination)', page: null, depth: 0 }], truncated: true });
  await flush();
  assert.equal(ui.status.textContent, 'No local bookmarks. Outline limited to first 256 bookmarks');
  assert.equal(ui.list.disabled, true);
  ui.select(1);
  ui.button.onclick();
  assert.deepEqual(ui.jumps, []);
});
