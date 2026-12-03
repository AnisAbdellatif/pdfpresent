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
  const call = async (command, args) => { calls.push([command, args]); return command === 'get_update_channel' ? 'beta' : 'PDFPresent is up to date.'; };
  initUpdates(call, root);
  await new Promise(r => setImmediate(r));
  assert.equal(beta.attrs['aria-pressed'], 'true');
  await stable.onclick();
  assert.deepEqual(calls.at(-1), ['set_update_channel', { channel: 'stable' }]);
  assert.equal(stable.attrs['aria-pressed'], 'true');
  await check.onclick();
  assert.equal(status.textContent, 'PDFPresent is up to date.');
  assert.ok(!check.disabled);
});
