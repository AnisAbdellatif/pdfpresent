import { call, subscribe, createImageSlot, createRefresh } from './bridge.js';
import { initLayoutEditor, dialogControls } from './layout-editor.js';
import { fmt, initTimingWarnings, renderStatus, setText } from './presenter-status.js';
import { initShortcuts } from './shortcuts.js';
import { initSlideTarget } from './slide-target.js';
import { initPdfNavigation } from './pdf-navigation.js';
import { initNotesFit } from './notes-fit.js';

const $ = (id) => document.getElementById(id);
const current = createImageSlot($('current'), report), next = createImageSlot($('next'), report);
const audienceImage = createImageSlot($('audience-image'), report);
const drafts = new Map(), thumbnails = [];
let state, noteKey, overviewStart = 1, opening = false, saving = false, importing = false;
const BATCH = 6;

function report(error, title = 'Something went wrong', retry) {
  $('error-panel').hidden = !error;
  setText('error-title', error ? title : '');
  setText('error', error ? String(error) : '');
  $('error-retry').hidden = !retry;
  $('error-retry').onclick = retry || null;
}
$('error-dismiss').onclick = () => report();
function updateImportControls() {
  const noDeck = state?.page == null;
  $('import-notes').disabled = noDeck || saving || importing;
  $('import-targets').disabled = noDeck || importing;
  $('notes').disabled = noDeck || importing;
  $('save-note').disabled = noDeck || saving || importing;
}
function noteStatus(text) {
  setText('note-status', text);
  $('note-status').dataset.state = text === 'Unsaved draft' ? 'dirty' : text === 'Saved' ? 'saved' : 'empty';
}

const fitNotes = initNotesFit($('notes'), $('notes-auto-fit'), [$('font')], $('notes-max-font'));
const timingWarnings = initTimingWarnings(() => { if (state) renderStatus(state, audienceImage, timingWarnings); });
const refresh = createRefresh(() => call('get_state'), (s) => {
  const deckChanged = state?.deck_id !== s.deck_id, pageChanged = state?.page !== s.page;
  const settingsChanged = state?.target_seconds !== s.target_seconds || state?.notes_font_px !== s.notes_font_px;
  const noteChanged = state?.note !== s.note;
  state = s;
  if (deckChanged) {
    drafts.clear();
    overviewStart = 1;
    setText('title', s.title || 'PDFPresent');
    $('empty-state').hidden = s.page != null;
    for (const id of ['jump', 'overview-toggle', 'first', 'last']) $(id).disabled = s.page == null;
    setText('target-import-status', '');
  }
  $('previous').disabled = s.page == null || s.page === 1;
  $('next-button').disabled = s.next_page == null;
  updateImportControls();
  $('timer-auto-start').checked = s.timer_auto_start;
  if (deckChanged || pageChanged) {
    const count = s.page == null ? 'No deck' : `${s.page} / ${s.page_count}`;
    setText('counter', count);
    setText('focus-counter', count);
    $('jump').max = s.page_count || 1;
    $('jump').value = s.page ?? '';
    noteKey = `${s.deck_id}:${s.page}`;
    $('notes').value = drafts.get(noteKey) ?? s.note;
    noteStatus(drafts.has(noteKey) ? 'Unsaved draft' : '');
    setText('current-label', s.page == null ? 'Current slide · Private' : `Current · Slide ${s.page} · Private`);
    setText('next-label', s.next_page == null ? 'Next · Private' : `Next · Slide ${s.next_page} · Private`);
    setText('notes-slide', s.page == null ? 'Private' : `Slide ${s.page} · Private`);
    $('current-placeholder').hidden = s.page != null;
    $('next-placeholder').hidden = s.next_page != null;
    setText('next-placeholder', s.page == null ? 'No PDF loaded' : 'End of deck');
    void current(s.deck_id, s.page);
    void next(s.deck_id, s.next_page);
    if ($('overview').open) {
      if (deckChanged) renderOverview();
      else updateOverviewSelection();
    }
  }
  if (noteChanged && !drafts.has(noteKey)) $('notes').value = s.note;
  renderStatus(s, audienceImage, timingWarnings);
  updateSlideTarget(s);
  if (settingsChanged) {
    $('duration').value = s.target_seconds / 60;
    $('font').value = s.notes_font_px;
    setText('font-value', `${s.notes_font_px} px`);
    $('notes').style?.setProperty('--notes-font', `${s.notes_font_px}px`);
  }
  if (deckChanged || pageChanged || noteChanged) fitNotes();
  updatePdfNavigation(s);
});
async function intent(type, extra = {}, deckId) {
  const args = { intent: { type, ...extra } };
  if (deckId !== undefined) args.deckId = deckId;
  try { await call('dispatch', args); await refresh(); }
  catch (error) { report(error); }
}
function updateOverviewSelection() {
  for (const button of $('thumbnails').children) {
    const selected = Number(button.dataset.page) === state.page;
    button.setAttribute('aria-current', selected ? 'page' : 'false');
    button.querySelector('.thumbnail-current').hidden = !selected;
  }
}
function renderOverview() {
  for (const clear of thumbnails.splice(0)) void clear(null, null);
  $('thumbnails').replaceChildren();
  if (!$('overview').open || !state?.page_count) return;
  const end = Math.min(overviewStart + BATCH - 1, state.page_count);
  $('overview-range').textContent = `Slides ${overviewStart}–${end} of ${state.page_count}`;
  $('overview-previous').disabled = overviewStart === 1;
  $('overview-next').disabled = end === state.page_count;
  for (let page = overviewStart; page <= end; page++) {
    const button = document.createElement('button'), img = document.createElement('img');
    button.type = 'button'; button.dataset.page = page;
    img.alt = ''; img.hidden = true;
    const frame = document.createElement('span'), badge = document.createElement('span');
    frame.className = 'thumbnail-frame'; frame.append(img);
    badge.className = 'thumbnail-current'; badge.textContent = 'Current';
    button.append(frame, `Slide ${page}`, badge);
    button.onclick = () => intent('jump', { page });
    $('thumbnails').append(button);
    const slot = createImageSlot(img, report);
    thumbnails.push(slot);
    void slot(state.deck_id, page);
  }
  updateOverviewSelection();
}

function confirmDiscard() {
  const pages = Array.from(drafts.keys(), key => Number(key.split(':')[1])).sort((a, b) => a - b);
  setText('discard-detail', `Unsaved notes on ${pages.length === 1 ? 'slide' : 'slides'} ${pages.join(', ')} will be discarded if another PDF opens. Saved notes are not affected.`);
  const dialog = $('discard-dialog');
  dialog.returnValue = 'cancel';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'discard'), { once: true });
    dialog.showModal();
  });
}
$('open').onclick = async () => {
  if (opening || importing) return;
  opening = true;
  try {
    if (drafts.size && !await confirmDiscard()) return;
    report();
    await call('open_pdf');
    await refresh();
  } catch (error) { report(error, 'Could not open PDF', () => $('open').click()); }
  finally { opening = false; }
};
$('open-empty').onclick = () => $('open').click();
$('previous').onclick = () => intent('previous');
$('next-button').onclick = () => intent('next');
// The field always shows the current slide; a typed number jumps on Enter or blur, anything else snaps back.
$('jump').onchange = async () => {
  const page = $('jump').valueAsNumber;
  if (Number.isInteger(page) && page >= 1 && page <= state?.page_count && page !== state.page) await intent('jump', { page });
  $('jump').value = state?.page ?? '';
};
$('jump').onkeydown = (e) => {
  if (e.key === 'Escape') $('jump').value = state?.page ?? '';
  if (e.key === 'Enter' || e.key === 'Escape') $('jump').blur();
};
for (const b of document.querySelectorAll('[data-intent]')) b.onclick = () => intent(b.dataset.intent);
for (const b of document.querySelectorAll('[data-window]')) b.onclick = async () => {
  try { await call('audience_window', { action: b.dataset.window }); await refresh(); }
  catch (error) { report(error, 'Could not change audience window'); }
};
$('pause').onclick = () => intent('toggle_timer');
$('reset').onclick = () => intent('reset_timer');
$('timer-auto-start').onchange = () => intent('set_timer_auto_start', { enabled: $('timer-auto-start').checked });
$('duration').onchange = () => { if ($('duration').reportValidity() && $('duration').value) void intent('set_target', { seconds: $('duration').valueAsNumber * 60 }); };
$('font').oninput = () => setText('font-value', `${$('font').value} px`);
$('font').onchange = () => intent('set_notes_font', { pixels: $('font').valueAsNumber });
$('notes').oninput = () => { drafts.set(noteKey, $('notes').value); noteStatus('Unsaved draft'); fitNotes(); };
async function saveNote(deckId, page, key, text) {
  if (saving || importing || state.deck_id !== deckId) return;
  saving = true;
  updateImportControls();
  report();
  try {
    await call('save_note', { deckId, page, text });
    if (drafts.get(key) === text) drafts.delete(key);
    if (noteKey === key && !drafts.has(key)) noteStatus('Saved');
    await refresh();
  } catch (error) {
    if (state.deck_id !== deckId) return;
    if (!drafts.has(key)) drafts.set(key, text);
    const conflict = String(error).includes('changed on disk');
    report(`${error}. Your draft is still here.`, conflict ? 'Notes file changed' : 'Notes were not saved',
      conflict ? null : () => { if (drafts.has(key)) void saveNote(deckId, page, key, drafts.get(key)); });
    if (noteKey === key) noteStatus('Unsaved draft');
  } finally { saving = false; updateImportControls(); }
}
$('save-note').onclick = () => saveNote(state.deck_id, state.page, noteKey, $('notes').value);
async function importSlideData(kind, label) {
  if (!state?.page || opening || importing || (kind === 'notes' && saving)) return;
  if (kind === 'notes' && drafts.size) return report('Save your unsaved notes before importing.', 'Notes were not imported');
  const { deck_id: deckId, page } = state;
  importing = true;
  updateImportControls();
  report();
  try {
    if (!await call('import_slide_data', { deckId, page, kind })) return;
    await refresh();
    if (state.deck_id === deckId) {
      if (kind === 'notes') noteStatus('Notes imported');
      else setText('target-import-status', 'Slide targets imported');
    }
  } catch (error) { report(error, `Could not import ${label}`); }
  finally { importing = false; updateImportControls(); }
}
$('import-notes').onclick = () => importSlideData('notes', 'notes');
$('import-targets').onclick = () => importSlideData('slide_targets', 'slide targets');
const overview = dialogControls($('overview'), $('overview-toggle'), $('overview-close'));
$('overview-toggle').onclick = () => {
  overviewStart = Math.floor((state.page - 1) / BATCH) * BATCH + 1;
  overview.open(true);
  renderOverview();
};
$('overview').addEventListener('close', renderOverview);
$('overview-previous').onclick = () => { overviewStart -= BATCH; renderOverview(); };
$('overview-next').onclick = () => { overviewStart += BATCH; renderOverview(); };

// Top-bar menus: one open at a time; an item click, outside click or Escape closes them.
const menus = [...document.querySelectorAll('details.menu')];
for (const m of menus) m.ontoggle = () => { if (m.open) for (const o of menus) if (o !== m) o.open = false; };
window.addEventListener('click', (e) => {
  for (const m of menus) if (m.open && (!m.contains(e.target) || e.target.closest('.menu-list button'))) m.open = false;
});
window.addEventListener('keydown', (e) => {
  const m = menus.find((m) => m.open);
  if (e.key !== 'Escape' || !m) return;
  e.preventDefault();
  m.open = false;
  m.querySelector('summary').focus();
});

const shortcutAction = initShortcuts($('shortcut-settings'));
const mac = /Mac/.test(navigator.userAgentData?.platform ?? navigator.platform);
setText('open-shortcut', mac ? '⌘O' : 'Ctrl+O');
window.addEventListener('keydown', (event) => {
  if ($('discard-dialog').open || $('overview').open || $('layout-editor').open) return;
  if (!event.defaultPrevented && !event.altKey && !event.shiftKey &&
      (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && event.key.toLowerCase() === 'o') {
    event.preventDefault();
    if (!event.repeat) $('open').click();
    return;
  }
  if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented || event.isComposing || !state?.page ||
      (event.shiftKey && !/^[a-z]$/i.test(event.key)) ||
      event.target.closest?.('input, textarea, select, [contenteditable], .menu, #layout-editor, #layout-toggle, #shortcut-settings') ||
      (event.key === ' ' && event.target.closest?.('button'))) return;
  const action = shortcutAction(event.key);
  if (!action) return;
  event.preventDefault();
  if (event.repeat && (action === 'toggle_blank' || action === 'toggle_freeze')) return;
  if (action === 'first' || action === 'last') void intent('jump', { page: action === 'first' ? 1 : state.page_count });
  else void intent(action);
});
initLayoutEditor();
const updateSlideTarget = initSlideTarget($('slide-target'), (data) => intent('set_slide_target', data), fmt);
const updatePdfNavigation = initPdfNavigation({ call, jump: (page, deckId) => intent('jump', { page }, deckId) });
subscribe(refresh).catch(report).then(refresh);
setInterval(refresh, 1000);
