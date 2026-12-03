// Drives the real presenter and audience windows. Start the app through scripts/e2e/run.mjs (or see docs/DEVELOPMENT.md "Local desktop E2E").
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, describe, test } from 'node:test';
import { connect } from './driver.mjs';

const shots = process.env.E2E_SCREENSHOTS ?? 'e2e-screenshots';
const pdf = process.env.E2E_PDF; // set by run.mjs so notes can be checked on disk
let ui, shotNumber = 0;
const shot = name => ui.screenshot(shots, `${String(++shotNumber).padStart(2, '0')}-${name}`);
const page = () => ui.prop('#slide-progress', 'value');
const atPage = n => ui.waitFor(`return document.querySelector('#slide-progress')?.value === ${n} && document.querySelector('#counter')?.textContent.startsWith('${n} ')`, `page ${n}`);
const mode = () => ui.evaluate("return document.querySelector('#audience-summary').dataset.mode");

before(async () => {
  ui = await connect();
  await ui.rendered('#current');
});
after(() => ui?.close());
beforeEach(async () => {
  await ui.evaluate('document.activeElement?.blur()');
  for (const dialog of await ui.evaluate("return [...document.querySelectorAll('dialog[open]')].map(d => d.id)")) {
    await ui.evaluate(`document.getElementById(${JSON.stringify(dialog)}).close()`);
  }
  await ui.switchTo('presenter');
  await ui.press('Home');
  await atPage(1);
  await ui.click('#live');
});

describe('navigation', () => {
  test('Previous and Next buttons move through the deck and disable at the ends', async () => {
    assert.equal(await ui.prop('#previous', 'disabled'), true);
    await ui.click('#next-button');
    await atPage(2);
    assert.equal(await ui.prop('#next-button', 'disabled'), true);
    assert.equal(await ui.text('#next-placeholder'), 'End of deck');
    await ui.click('#previous');
    await atPage(1);
  });

  test('typing a slide number jumps; an invalid number snaps back', async () => {
    await ui.fill('#jump', 2, 'change');
    await atPage(2);
    await ui.fill('#jump', 99, 'change');
    await ui.waitFor("return document.querySelector('#jump').value === '2'", 'invalid slide number to reset');
    assert.equal(await page(), 2);
  });

  test('Go to menu: Last, Back, First', async () => {
    await ui.menuClick('#last');
    await atPage(2);
    await ui.menuClick('#back');
    await atPage(1);
    await ui.click('#next-button');
    await atPage(2);
    await ui.menuClick('#first');
    await atPage(1);
  });

  test('overview lists every slide, marks the current one and jumps on click', async () => {
    await ui.menuClick('#overview-toggle');
    await ui.waitFor("return document.querySelectorAll('#thumbnails button').length === 2", 'two thumbnails');
    await ui.waitFor("return [...document.querySelectorAll('#thumbnails img')].every(i => !i.hidden && i.naturalWidth > 0)", 'thumbnails to render');
    assert.equal(await ui.attr('#thumbnails button[data-page="1"]', 'aria-current'), 'page');
    await shot('overview');
    await ui.click('#thumbnails button[data-page="2"]');
    await atPage(2);
    assert.equal(await ui.attr('#thumbnails button[data-page="2"]', 'aria-current'), 'page');
  });
});

describe('keyboard shortcuts', () => {
  test('built-in keys navigate', async () => {
    await ui.press('ArrowRight');
    await atPage(2);
    await ui.press('ArrowLeft');
    await atPage(1);
    await ui.press('End');
    await atPage(2);
    await ui.press('PageUp');
    await atPage(1);
  });

  test('B blacks out the audience and F freezes it; the radio items follow', async () => {
    await ui.press('b');
    await ui.waitFor("return document.querySelector('#blank').getAttribute('aria-pressed') === 'true'", 'black');
    assert.equal(await mode(), 'black');
    await ui.press('b');
    await ui.waitFor("return document.querySelector('#live').getAttribute('aria-pressed') === 'true'", 'live');
    await ui.press('f');
    await ui.waitFor("return document.querySelector('#freeze').getAttribute('aria-pressed') === 'true'", 'freeze');
    assert.equal(await mode(), 'frozen');
    await ui.press('f');
    await ui.waitFor("return document.querySelector('#live').getAttribute('aria-pressed') === 'true'", 'live');
  });

  test('shortcuts ignore typing in the notes field', async () => {
    await ui.evaluate("document.querySelector('#notes').focus()");
    await ui.press('b');
    assert.equal(await mode(), 'live');
  });

  test('a captured shortcut works, conflicts are refused and Reset restores defaults', async () => {
    await ui.menuClick('#layout-toggle');
    await ui.click('#shortcut-next-edit');
    assert.equal(await ui.text('#shortcut-next-keys'), 'Press keys…');
    await ui.press('b'); // already Black screen
    assert.match(await ui.text('#shortcut-settings [role="status"]'), /already used by Black screen/);
    await ui.press('n');
    assert.match(await ui.text('#shortcut-settings [role="status"]'), /Next set to N\./);
    await shot('shortcuts');
    await ui.evaluate("document.querySelector('#layout-editor').close()");
    await ui.evaluate("document.activeElement?.blur()");
    await ui.press('n');
    await atPage(2);
    await ui.menuClick('#layout-toggle');
    await ui.click('#shortcut-reset');
    assert.equal(await ui.text('#shortcut-next-keys'), 'None');
  });
});

describe('audience window', () => {
  test('opens, shows the slide and follows navigation', async () => {
    await ui.click('#audience-toggle');
    await ui.waitFor("return document.querySelector('#audience-summary').dataset.visibility === 'visible'", 'audience window to show');
    await ui.switchTo('audience');
    const first = await ui.rendered('#slide');
    await shot('audience-window');
    await ui.switchTo('presenter');
    await ui.click('#next-button');
    await atPage(2);
    await ui.switchTo('audience');
    await ui.rendered('#slide', first);
    await ui.switchTo('presenter');
  });

  test('hidden visible slide becomes black before Show black, then Live reveals only the current page', async () => {
    await ui.switchTo('audience');
    await ui.rendered('#slide');
    await ui.switchTo('presenter');
    await ui.click('#audience-toggle');
    await ui.waitFor("return document.querySelector('#audience-summary').dataset.visibility === 'hidden'", 'audience window to hide');
    await ui.click('#next-button');
    await atPage(2);
    const display = await ui.waitFor("return document.querySelector('#audience-display').options[1]?.value", 'a display choice');
    await ui.fill('#audience-display', display, 'change');
    await ui.menuClick('#audience-show-black');
    await ui.waitFor("return document.querySelector('#audience-summary').dataset.visibility === 'visible' && document.querySelector('#audience-summary').dataset.mode === 'black'", 'black audience to show');
    assert.equal(await ui.prop('#audience-image', 'hidden'), true);
    await ui.switchTo('audience');
    assert.equal(await ui.prop('#slide', 'hidden'), true);
    await ui.switchTo('presenter');
    await ui.menuClick('#live');
    await ui.switchTo('audience');
    await ui.rendered('#slide');
    await ui.switchTo('presenter');
    assert.equal(await page(), 2);
  });

  test('black screen clears the audience image and Show live restores it', async () => {
    await ui.menuClick('#blank');
    await ui.waitFor("return document.querySelector('#blank').getAttribute('aria-pressed') === 'true'", 'black');
    await ui.switchTo('audience');
    await ui.waitFor("const i = document.querySelector('#slide'); return i.hidden || !i.getAttribute('src')", 'audience image to clear');
    await shot('audience-black');
    await ui.switchTo('presenter');
    await ui.menuClick('#live');
    await ui.switchTo('audience');
    await ui.rendered('#slide');
    await ui.switchTo('presenter');
  });

  test('freeze keeps the audience slide while the presenter moves on', async () => {
    await ui.switchTo('audience');
    const before = await ui.rendered('#slide');
    await ui.switchTo('presenter');
    await ui.menuClick('#freeze');
    await ui.click('#next-button');
    await atPage(2);
    await ui.switchTo('audience');
    assert.equal(await ui.prop('#slide', 'src'), before);
    await ui.switchTo('presenter');
    await ui.menuClick('#live');
    await ui.switchTo('audience');
    await ui.rendered('#slide', before);
    await ui.switchTo('presenter');
  });
});

describe('notes', () => {
  test('a draft is flagged, saved to the sidecar and restored after navigating away', async () => {
    const note = `e2e note ${Date.now()}`;
    await ui.fill('#notes', note);
    assert.equal(await ui.attr('#note-status', 'data-state'), 'dirty');
    await ui.click('#save-note');
    await ui.waitFor("return document.querySelector('#note-status').dataset.state === 'saved'", 'note to save');
    if (pdf) assert.match(await readFile(`${pdf}.presenter.json`, 'utf8'), new RegExp(note));
    await ui.press('End');
    await atPage(2);
    assert.equal(await ui.prop('#notes', 'value'), '');
    await ui.press('Home');
    await atPage(1);
    assert.equal(await ui.prop('#notes', 'value'), note);
  });

  test('unsaved drafts survive navigation', async () => {
    await ui.press('End');
    await atPage(2);
    await ui.fill('#notes', 'draft only');
    await ui.evaluate("document.activeElement?.blur()");
    await ui.press('Home');
    await atPage(1);
    await ui.press('End');
    await atPage(2);
    assert.equal(await ui.prop('#notes', 'value'), 'draft only');
    assert.equal(await ui.attr('#note-status', 'data-state'), 'dirty');
  });
});

describe('timer', () => {
  test('start, pause, resume and reset from Timer settings', async () => {
    const state = () => ui.attr('#timer-trigger', 'data-state');
    assert.equal(await state(), 'stopped');
    await ui.click('#timer-trigger');
    await ui.click('#pause');
    await ui.waitFor("return document.querySelector('#timer-trigger').dataset.state === 'running'", 'timer to run');
    await shot('timer-dialog');
    await ui.click('#pause');
    await ui.waitFor("return document.querySelector('#timer-trigger').dataset.state === 'paused'", 'timer to pause');
    await ui.click('#reset');
    await ui.waitFor("return document.querySelector('#timer-trigger').dataset.state === 'stopped'", 'timer to reset');
  });

  test('changing the talk length updates time left', async () => {
    await ui.click('#timer-trigger');
    await ui.fill('#duration', 5, 'change');
    await ui.waitFor("return document.querySelector('#time-left').textContent.trim() === '05:00'", 'time left of 05:00');
    await ui.fill('#duration', 20, 'change');
    await ui.waitFor("return document.querySelector('#time-left').textContent.trim() === '20:00'", 'time left of 20:00');
  });

  test('a slide target shows a readout and pacing', async () => {
    await ui.click('#timer-trigger');
    await ui.fill('#slide-target input', 90);
    await ui.click('#slide-target button');
    await ui.waitFor("return /left on slide/.test(document.querySelector('#slide-target-readout').textContent)", 'slide target readout');
    await ui.fill('#slide-target input', '');
    await ui.click('#slide-target button');
    await ui.waitFor("return document.querySelector('#slide-target-readout').textContent === 'No slide target'", 'slide target to clear');
  });
});

describe('layouts', () => {
  const layout = () => ui.evaluate('return document.body.dataset.layout');
  test('presets switch the workspace and are remembered; screenshot each', async () => {
    await shot('layout-standard');
    await ui.menuClick('#layout-toggle');
    await shot('layout-editor');
    await ui.click('[data-preset="focus"]');
    await ui.waitFor("return document.body.dataset.layout === 'focus'", 'focus layout');
    assert.equal(await ui.attr('[data-preset="focus"]', 'aria-pressed'), 'true');
    await ui.evaluate("document.querySelector('#layout-editor').close()");
    await shot('layout-notes-focus');
    assert.match(await ui.evaluate("return Object.values(localStorage).find(v => /focus/.test(v)) ?? ''"), /focus/);
    await ui.menuClick('#layout-toggle');
    await ui.click('[data-preset="custom"]');
    await ui.waitFor("return document.body.dataset.layout === 'custom'", 'custom layout');
    await ui.evaluate("document.querySelector('#layout-editor').close()");
    await shot('layout-custom');
    await ui.menuClick('#layout-toggle');
    await ui.click('[data-preset="standard"]');
    await ui.waitFor("return document.body.dataset.layout === 'standard'", 'standard layout');
    assert.equal(await layout(), 'standard');
  });
});

describe('last slide', () => {
  test('black screen on the last slide, for the record', async () => {
    await ui.press('End');
    await atPage(2);
    await ui.menuClick('#blank');
    await ui.waitFor("return document.querySelector('#blank').getAttribute('aria-pressed') === 'true'", 'black');
    await shot('presenter-black-last-slide');
    await ui.menuClick('#live');
  });
});
