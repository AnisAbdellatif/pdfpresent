import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const source = await readFile(new URL('../slide-target.js', import.meta.url), 'utf8');
const { initSlideTarget } = await import(`data:text/javascript,${encodeURIComponent(source)}`);

function harness(send) {
  const calls = [];
  const input = {
    value: '', disabled: true, valid: true,
    get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); },
    reportValidity() { return this.valid; },
  };
  const save = { disabled: true };
  let writes = 0, text = 'No slide target';
  const readout = {
    get textContent() { return text; },
    set textContent(value) { writes++; text = value; },
  };
  const elements = { input, button: save, '#slide-target-readout': readout };
  const form = { querySelector: (selector) => elements[selector] };
  const update = initSlideTarget(form, (data) => { calls.push(data); return send?.(data); },
    (seconds) => `00:${String(seconds).padStart(2, '0')}`);
  return {
    input, save, calls, update,
    get text() { return text; }, get writes() { return writes; },
    async submit() {
      let prevented = false;
      await form.onsubmit({ preventDefault() { prevented = true; } });
      assert.equal(prevented, true);
    },
  };
}

const page = (page = 1, target = null, remaining = target) => ({
  deck_id: 7, page, slide_target_seconds: target, slide_target_remaining_seconds: remaining,
});

test('slide target validates values and submits explicit set/clear payloads', async () => {
  const ui = harness();
  ui.update({ ...page(), deck_id: null, page: null });
  assert.ok(ui.input.disabled && ui.save.disabled);
  await ui.submit();
  ui.update(page(2));
  assert.ok(!ui.input.disabled && !ui.save.disabled);
  for (const value of ['0', '86401', '1.5', 'not a number']) {
    ui.input.value = value;
    await ui.submit();
  }
  ui.input.value = ''; // Native number inputs can report badInput with an empty value.
  ui.input.valid = false;
  await ui.submit();
  assert.deepEqual(ui.calls, []);
  ui.input.valid = true;
  for (const value of ['1', '86400', '']) {
    ui.input.value = value;
    await ui.submit();
  }
  assert.deepEqual(ui.calls, [1, 86400, null].map((seconds) => ({ deck_id: 7, page: 2, seconds })));
});

test('slide target input follows page, deck and server target, not timer polls', () => {
  const ui = harness();
  ui.update(page(1, 12));
  assert.equal(Number(ui.input.value), 12);
  ui.input.value = '47';
  ui.update(page(1, 12, 9));
  assert.equal(ui.input.value, '47');
  ui.update(page(1, 13, 9));
  assert.equal(Number(ui.input.value), 13);
  ui.input.value = '47';
  ui.update(page(2, 13));
  assert.equal(Number(ui.input.value), 13);
  ui.input.value = '47';
  ui.update({ ...page(2, 13), deck_id: 8 });
  assert.equal(Number(ui.input.value), 13);
  ui.update({ ...page(2), deck_id: 8 });
  assert.equal(ui.input.value, '');
});

test('slide target saves block only their page and late completion leaves other pages alone', async () => {
  const finish = [];
  const ui = harness(() => new Promise((resolve) => finish.push(resolve)));
  ui.update(page(1));
  ui.input.value = '45';
  const first = ui.submit();
  assert.ok(ui.input.disabled && ui.save.disabled);
  await ui.submit();
  ui.update(page(2));
  assert.ok(!ui.input.disabled && !ui.save.disabled);
  ui.update(page(1));
  assert.ok(ui.input.disabled && ui.save.disabled);
  ui.update(page(2));
  ui.input.value = '22';
  const second = ui.submit();
  finish[0]();
  await first;
  assert.equal(ui.input.value, '22');
  assert.ok(ui.input.disabled && ui.save.disabled);
  finish[1]();
  await second;
  assert.ok(!ui.input.disabled && !ui.save.disabled);
  assert.deepEqual(ui.calls, [
    { deck_id: 7, page: 1, seconds: 45 },
    { deck_id: 7, page: 2, seconds: 22 },
  ]);
});

test('slide target readout distinguishes unset, left, reached and overdue without repeat writes', () => {
  const ui = harness();
  for (const [remaining, text] of [[null, 'No slide target'], [5, '00:05 left on slide'],
    [0, 'Slide target reached'], [-7, '00:07 over slide target']]) {
    const state = page(1, remaining == null ? null : 10, remaining);
    ui.update(state);
    assert.equal(ui.text, text);
    const writes = ui.writes;
    ui.update(state);
    assert.equal(ui.writes, writes);
  }
});

test('slide target field reverts when a save is dropped, and keeps a saved value', async () => {
  const dropped = harness();
  dropped.update(page(2, 30));
  dropped.input.value = '45';
  await dropped.submit();
  assert.equal(dropped.input.value, '30');
  const saved = harness((data) => saved.update(page(2, data.seconds)));
  saved.update(page(2, 30));
  saved.input.value = '45';
  await saved.submit();
  assert.equal(saved.input.value, '45');
});
