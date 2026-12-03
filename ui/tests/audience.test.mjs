import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = (await readFile(new URL('../audience.js', import.meta.url), 'utf8')).replace(/^import .*;\r?\n/gm, '');

test('black preflight clears prior slide and acknowledges only a fresh black snapshot', async () => {
  const events = {}, calls = [], clears = [];
  let snapshot = { blank: false, deck_id: 1, page: 2 };
  let resolveFetch;
  const context = {
    document: { getElementById: () => ({}) }, console,
    call: async (name, args) => {
      calls.push([name, args]);
      if (name === 'get_state') return new Promise(resolve => { resolveFetch = () => resolve(snapshot); });
    },
    subscribe: async (handler, name = 'presentation-changed') => { events[name] = handler; },
    createImageSlot: () => async (deck, page) => { clears.push([deck, page]); },
    createRefresh(fetch, render) {
      let running = false, queued = false;
      return async () => {
        if (running) { queued = true; return; }
        running = true;
        do { queued = false; await render(await fetch()); } while (queued);
        running = false;
      };
    },
  };
  vm.runInNewContext(source, context);
  await new Promise(setImmediate);
  assert.ok(resolveFetch);
  snapshot = { blank: false, deck_id: 1, page: 2 };
  events['audience-black-preflight']({ payload: 9 });
  resolveFetch();
  await new Promise(setImmediate);
  assert.equal(calls.filter(([name]) => name === 'audience_black_ready').length, 0);
  snapshot = { blank: true, deck_id: null, page: null };
  resolveFetch();
  await new Promise(setImmediate);
  events['audience-black-preflight']({ payload: 10 });
  resolveFetch();
  await new Promise(setImmediate);
  assert.deepEqual(clears.at(-1), [null, null]);
  assert.equal(calls.filter(([name]) => name === 'audience_black_ready').at(-1)?.[1]?.token, 10);
});
