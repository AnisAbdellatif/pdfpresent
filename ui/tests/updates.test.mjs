import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../updates.js', import.meta.url), 'utf8');
const { initUpdates } = await import(`data:text/javascript,${encodeURIComponent(source)}`);
const node = (dataset = {}) => ({ dataset, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } });

test('channel buttons persist and mark the choice; check reports the result', async () => {
  const [stable, beta] = [node({ channel: 'stable' }), node({ channel: 'beta' })];
  const check = node(), status = node();
  const root = { querySelectorAll: () => [stable, beta], getElementById: (id) => (id === 'update-check' ? check : status) };
  const calls = [];
  const replies = { get_update_channel: 'beta', set_update_channel: null, check_for_updates: 'PDFPresent is up to date.' };
  const call = async (command, args) => { calls.push([command, args]); return replies[command]; };
  initUpdates(call, root, { subscribe: async () => {}, confirmUnsaved: async () => true });
  await new Promise(r => setImmediate(r));
  assert.equal(beta.attrs['aria-pressed'], 'true');
  await stable.onclick();
  assert.deepEqual(calls.at(-1), ['set_update_channel', { channel: 'stable' }]);
  assert.equal(stable.attrs['aria-pressed'], 'true');
  assert.equal(status.textContent, 'Updates now follow the stable channel.');
  replies.set_update_channel = 'Updates are disabled in development builds.';
  await beta.onclick();
  assert.equal(status.textContent, 'Updates are disabled in development builds.');
  await check.onclick();
  assert.equal(status.textContent, 'PDFPresent is up to date.');
  assert.ok(!check.disabled);
});

test('install request waits for unsaved changes to be confirmed', async () => {
  const status = node();
  const root = { querySelectorAll: () => [], getElementById: (id) => (id === 'update-status' ? status : node()) };
  const calls = [];
  let handler, confirm = false;
  const call = async (command) => { calls.push(command); return 'stable'; };
  const subscribe = async (h, event) => { assert.equal(event, 'update-install-requested'); handler = h; };
  initUpdates(call, root, { subscribe, confirmUnsaved: async () => confirm });
  await handler();
  assert.equal(status.textContent, 'Update postponed: unsaved changes.');
  assert.ok(!calls.includes('install_update'));
  confirm = true;
  await handler();
  assert.equal(calls.at(-1), 'install_update');
  assert.equal(status.textContent, 'Installing…');
});
