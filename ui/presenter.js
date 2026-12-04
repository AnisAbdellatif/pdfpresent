import { call, subscribe, createImageSlot, createRefresh } from './bridge.js';
import { initLayoutEditor, dialogControls } from './layout-editor.js';
import { fmt, initTimingWarnings, renderDisplays, renderStatus, setText } from './presenter-status.js';
import { fileShortcutLabel, initShortcuts } from './shortcuts.js';
import { initSlideTarget } from './slide-target.js';
import { initPdfNavigation } from './pdf-navigation.js';
import { initNotesFit } from './notes-fit.js';
import { initUpdates } from './updates.js';

const $ = (id) => document.getElementById(id);
const current = createImageSlot($('current'), report), next = createImageSlot($('next'), report);
const audienceImage = createImageSlot($('audience-image'), report);
const drafts = new Map(), thumbnails = [];
let state, noteKey, thumbObserver, opening = false, saving = false, importing = false, savingProject = false, closing = false, closeQueued = false, showing = false;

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
  $('import-notes').disabled = noDeck || saving || importing || savingProject;
  $('import-targets').disabled = noDeck || importing || savingProject;
  $('notes').disabled = noDeck || importing;
  $('save-note').disabled = noDeck || saving || importing || savingProject;
  $('save-project').disabled = noDeck || saving || importing || savingProject || opening || closing;
  $('close-file').disabled = noDeck || saving || importing || savingProject || opening || closing;
  $('open').disabled = saving || importing || savingProject || opening || closing;
  $('audience-show-black').disabled = state?.audience_visible !== false || showing || savingProject;
  if (closeQueued && !(opening || saving || importing || savingProject)) { closeQueued = false; void requestClose(); }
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
    setText('title', s.title || 'PDFPresent');
    $('empty-state').hidden = s.page != null;
    for (const id of ['jump', 'overview-toggle', 'back', 'first', 'last']) $(id).disabled = s.page == null;
    setText('target-import-status', '');
    setText('project-status', '');
    if (s.page == null) loadRecent();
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
  renderDisplays(s);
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
  if (type === 'set_slide_target' && (savingProject || opening || closing)) return;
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
  thumbObserver?.disconnect();
  for (const clear of thumbnails.splice(0)) void clear(null, null);
  $('thumbnails').replaceChildren();
  if (!$('overview').open || !state?.page_count) return;
  $('overview-range').textContent = `${state.page_count} slides`;
  // Each slide is a full-size render, so only thumbnails near the viewport are loaded; others are released.
  const slots = new Map();
  thumbObserver = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      const slot = slots.get(target);
      void (isIntersecting ? slot(state.deck_id, Number(target.dataset.page)) : slot(null, null));
    }
  }, { root: $('thumbnails'), rootMargin: '50% 0px' });
  const deckId = state.deck_id;
  for (let page = 1; page <= state.page_count; page++) {
    const button = document.createElement('button'), img = document.createElement('img');
    button.type = 'button'; button.dataset.page = page;
    img.alt = ''; img.hidden = true;
    const frame = document.createElement('span'), badge = document.createElement('span');
    frame.className = 'thumbnail-frame'; frame.append(img);
    badge.className = 'thumbnail-current'; badge.textContent = 'Current';
    button.append(frame, `Slide ${page}`, badge);
    button.onclick = () => intent('jump', { page }, deckId);
    $('thumbnails').append(button);
    const slot = createImageSlot(img, report, 640);
    slots.set(button, slot);
    thumbnails.push(slot);
    thumbObserver.observe(button);
  }
  updateOverviewSelection();
  $('thumbnails').querySelector('[aria-current=page]')?.scrollIntoView({ block: 'center' });
}

function confirmDiscard(close = false, verb = close ? 'close' : 'open') {
  const pages = Array.from(drafts.keys(), key => Number(key.split(':')[1])).sort((a, b) => a - b);
  setText('discard-title', `Discard changes and ${verb}?`);
  setText('discard-confirm', `Discard changes and ${verb}`);
  const notes = pages.length ? `Unsaved notes on ${pages.length === 1 ? 'slide' : 'slides'} ${pages.join(', ')} will be discarded. ` : '';
  const project = state?.project_dirty ? 'Unsaved project notes and slide targets will be discarded. ' : '';
  setText('discard-detail', `${close ? 'Closing the presenter' : 'Opening another PDF or project'} will lose pending changes. ${notes}${project}Save Project first to keep them.`);
  const dialog = $('discard-dialog');
  dialog.returnValue = 'cancel';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'discard'), { once: true });
    dialog.showModal();
  });
}
$('open').onclick = async () => {
  if (opening || importing || saving || savingProject || closing) return;
  opening = true;
  updateImportControls();
  try {
    if ((drafts.size || state?.project_dirty) && !await confirmDiscard()) return;
    report();
    await call('open_pdf');
    await refresh();
  } catch (error) { report(error, 'Could not open PDF or project', () => $('open').click()); }
  finally { opening = false; updateImportControls(); }
};
$('close-file').onclick = async () => {
  if (opening || importing || saving || savingProject || closing) return;
  opening = true;
  updateImportControls();
  try {
    if ((drafts.size || state?.project_dirty) && !await confirmDiscard(false, 'close')) return;
    report();
    await call('close_file');
    await refresh();
  } catch (error) { report(error, 'Could not close file', () => $('close-file').click()); }
  finally { opening = false; updateImportControls(); }
};
$('open-empty').onclick = () => $('open').click();
async function openRecent(path) {
  if (opening || importing || saving || savingProject || closing) return;
  opening = true;
  updateImportControls();
  try {
    report();
    await call('open_recent', { path });
    await refresh();
  } catch (error) { report(error, 'Could not open file', () => openRecent(path)); }
  finally { opening = false; updateImportControls(); }
}
// Fixed-position tooltip: the scrolling list would clip a CSS pseudo-element.
function showTip(target, text) {
  const tip = $('recent-tip'), r = target.getBoundingClientRect();
  tip.textContent = text;
  tip.style.left = `${r.right + 8}px`;
  tip.style.top = `${r.top + r.height / 2}px`;
  tip.hidden = false;
}
async function loadRecent() {
  let files = [];
  try { files = await call('recent_files') || []; } catch { /* history is optional */ }
  $('recent').hidden = !files.length;
  if (!files.length) return;
  $('recent-list').replaceChildren(...files.map(({ path, name, project }) => {
    const li = document.createElement('li'), b = document.createElement('button');
    b.type = 'button'; b.className = 'recent-item';
    b.onmouseenter = b.onfocus = () => showTip(b, path);
    b.onmouseleave = b.onblur = () => { $('recent-tip').hidden = true; };
    b.textContent = name + (project ? ' (project)' : '');
    b.onclick = () => openRecent(path);
    li.append(b);
    return li;
  }));
}
$('previous').onclick = () => intent('previous');
$('next-button').onclick = () => intent('next');
// The field always shows the current slide; a typed number jumps on Enter or blur, anything else snaps back.
$('jump').onchange = async () => {
  const page = $('jump').valueAsNumber;
  if (Number.isInteger(page) && page >= 1 && page <= state?.page_count && page !== state.page) await intent('jump', { page }, state.deck_id);
  $('jump').value = state?.page ?? '';
};
$('jump').onkeydown = (e) => {
  if (e.key === 'Escape') $('jump').value = state?.page ?? '';
  if (e.key === 'Enter' || e.key === 'Escape') $('jump').blur();
};
// Show live, Freeze slide and Black screen are one atomic choice.
for (const [id, mode] of [['live', 'live'], ['freeze', 'frozen'], ['blank', 'black']]) {
  $(id).onclick = () => intent('set_output_mode', { mode }, state?.deck_id ?? undefined);
}
// First and Last are not backend intents: they are jumps to the ends of the deck.
const jumpToEnd = (action) => intent('jump', { page: action === 'first' ? 1 : state.page_count }, state.deck_id);
for (const b of document.querySelectorAll('[data-intent]')) b.onclick = () => ['first', 'last'].includes(b.dataset.intent) ? jumpToEnd(b.dataset.intent) : intent(b.dataset.intent);
for (const b of document.querySelectorAll('[data-window]')) b.onclick = async () => {
  const show = b.dataset.window === 'show_black' || (b.dataset.window === 'toggle' && state?.audience_visible === false);
  if (show && (showing || savingProject || (b.dataset.window === 'show_black' && state?.audience_visible !== false))) return;
  if (show) { showing = true; updateImportControls(); }
  try { await call('audience_window', { action: b.dataset.window, displayId: show ? $('audience-display').value || null : null }); await refresh(); }
  catch (error) { report(error, 'Could not change audience window'); }
  finally { if (show) { showing = false; updateImportControls(); } }
};
$('pause').onclick = () => intent('toggle_timer');
$('reset').onclick = () => intent('reset_timer');
$('timer-auto-start').onchange = () => intent('set_timer_auto_start', { enabled: $('timer-auto-start').checked });
$('duration').onchange = () => { if ($('duration').reportValidity() && $('duration').value) void intent('set_target', { seconds: $('duration').valueAsNumber * 60 }); };
$('font').oninput = () => setText('font-value', `${$('font').value} px`);
$('font').onchange = () => intent('set_notes_font', { pixels: $('font').valueAsNumber });
$('notes').oninput = () => { drafts.set(noteKey, $('notes').value); noteStatus('Unsaved draft'); fitNotes(); };
async function saveNote(deckId, page, key, text) {
  if (saving || importing || savingProject || opening || closing || state.deck_id !== deckId) return;
  saving = true;
  updateImportControls();
  report();
  try {
    await call('save_note', { deckId, page, text });
    if (drafts.get(key) === text) drafts.delete(key);
    if (noteKey === key && !drafts.has(key)) noteStatus(state.is_project ? 'Staged in project — Save Project to keep changes' : 'Saved');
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
$('save-project').onclick = async () => {
  if (!state?.page || savingProject || saving || importing || opening || closing) return;
  const { deck_id: deckId, is_project: isProject } = state;
  const savedDrafts = new Map([...drafts].filter(([key]) => key.startsWith(`${deckId}:`)));
  const payload = Object.fromEntries([...savedDrafts].map(([key, text]) => [Number(key.split(':')[1]), text]));
  savingProject = true;
  updateImportControls();
  setText('project-status', '');
  report();
  try {
    if (!await call('save_project', { deckId, drafts: payload })) return;
    if (state.deck_id === deckId) {
      if (isProject) {
        for (const [key, text] of savedDrafts) if (drafts.get(key) === text) drafts.delete(key);
        noteStatus(drafts.has(noteKey) ? 'Unsaved draft' : 'Saved in project');
      }
      setText('project-status', isProject ? 'Project saved' : 'Project exported — source PDF notes unchanged');
    }
    await refresh();
  } catch (error) { report(error, 'Project was not saved'); }
  finally { savingProject = false; updateImportControls(); }
};
async function importSlideData(kind, label) {
  if (!state?.page || opening || closing || importing || savingProject || (kind === 'notes' && saving)) return;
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
$('notes-help').onclick = () => $('notes-help-dialog').showModal();
$('import-notes').onclick = () => importSlideData('notes', 'notes');
$('import-targets').onclick = () => importSlideData('slide_targets', 'slide targets');
const overview = dialogControls($('overview'), $('overview-toggle'), $('overview-close'));
$('overview-toggle').onclick = () => {
  overview.open(true);
  renderOverview();
};
$('overview').addEventListener('close', renderOverview);

// Top-bar menus: one open at a time; an item click, outside click or Escape closes them.
const menus = [...document.querySelectorAll('details.menu')];
for (const m of menus) m.ontoggle = () => { if (m.open) for (const o of menus) if (o !== m) o.open = false; };
window.addEventListener('click', (e) => {
  for (const m of menus) if (m.open && (!m.contains(e.target) || e.target.closest('.menu-list > button'))) m.open = false;
});
window.addEventListener('keydown', (e) => {
  const m = menus.find((m) => m.open);
  if (e.key !== 'Escape' || !m) return;
  e.preventDefault();
  m.open = false;
  m.querySelector('summary').focus();
});

const mac = /Mac/.test(navigator.userAgentData?.platform ?? navigator.platform);
const fileButtons = { open: 'open', save_project: 'save-project' };
const presentationButtons = {
  back: 'back', overview: 'overview-toggle', outline: 'outline-toggle',
  toggle_timer: 'pause', reset_timer: 'reset',
  audience_toggle: 'audience-toggle', audience_fullscreen: 'audience-fullscreen', audience_swap: 'audience-swap',
};
const repeatableShortcuts = ['previous', 'next', 'first', 'last'];
const shortcutAction = initShortcuts($('shortcut-settings'), undefined, mac, undefined, bindings => {
  for (const [action, label] of [['open', 'open-shortcut'], ['save_project', 'save-shortcut']]) {
    const key = bindings[action];
    setText(label, fileShortcutLabel(key, mac));
    $(label).hidden = !key;
    if (action === 'open') { setText('open-empty-shortcut', fileShortcutLabel(key, mac)); $('open-empty-shortcut').hidden = !key; }
    const button = $(fileButtons[action]);
    if (key) button.setAttribute('aria-keyshortcuts', key.replace('Ctrl', 'Control'));
    else button.removeAttribute('aria-keyshortcuts');
  }
});
window.addEventListener('keydown', (event) => {
  if ($('discard-dialog').open || $('overview').open || $('layout-editor').open) return;
  const action = event.defaultPrevented || event.isComposing ? null : shortcutAction(event);
  if (!action) return;
  if (Object.hasOwn(fileButtons, action) && (event.ctrlKey || event.metaKey || !event.target.closest?.('input, textarea, select, [contenteditable]'))) {
    const button = $(fileButtons[action]);
    event.preventDefault();
    if (!event.repeat && !button.disabled) button.click();
    return;
  }
  const audienceOnly = ['audience_toggle', 'audience_fullscreen', 'audience_swap'].includes(action) && $(presentationButtons[action]) && !$(presentationButtons[action]).disabled;
  if ((!state?.page && !audienceOnly) || Object.hasOwn(fileButtons, action) || opening || closing ||
      event.target.closest?.('input, textarea, select, [contenteditable], .menu[open], #layout-editor, #layout-toggle, #shortcut-settings, .edit-overlay, #layout-toolbar') ||
      (event.key === ' ' && event.target.closest?.('button, summary'))) return;
  event.preventDefault();
  if (event.repeat && !repeatableShortcuts.includes(action)) return;
  if (Object.hasOwn(presentationButtons, action)) $(presentationButtons[action]).click();
  else if (action === 'first' || action === 'last') void jumpToEnd(action);
  else void intent(action);
});
initLayoutEditor();
initUpdates(call, document, {
  subscribe,
  confirmUnsaved: async () => {
    if (closing || opening || saving || importing || savingProject || $('discard-dialog').open) return false;
    return !(drafts.size || state?.project_dirty) || confirmDiscard(true, 'restart');
  },
});
const updateSlideTarget = initSlideTarget($('slide-target'), (data) => intent('set_slide_target', data), fmt);
const updatePdfNavigation = initPdfNavigation({ call, jump: (page, deckId) => intent('jump', { page }, deckId) });
subscribe(refresh).catch(report).then(refresh);
// A close request is never dropped: other dialogs are closed, and busy work queues it.
async function requestClose() {
  if (closing || $('discard-dialog').open) return;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  if (opening || saving || importing || savingProject) { closeQueued = true; return; }
  closing = true;
  updateImportControls();
  try {
    if ((drafts.size || state?.project_dirty) && !await confirmDiscard(true)) return;
    await call('exit_presenter');
  } catch (error) { report(error, 'Could not close presenter'); }
  finally { closing = false; updateImportControls(); }
}
subscribe(requestClose, 'presentation-close-requested').catch(report);
setInterval(refresh, 1000);
