import { call, subscribe, createImageSlot, createRefresh } from './bridge.js';
import { initLayoutEditor } from './layout-editor.js';
import { initShortcuts } from './shortcuts.js';
import { initSlideTarget } from './slide-target.js';
import { initPdfNavigation } from './pdf-navigation.js';

const $ = (id) => document.getElementById(id);
const current = createImageSlot($('current'), report), next = createImageSlot($('next'), report);
const drafts = new Map(), thumbnails = [];
let state, noteKey, overviewStart = 1;
const BATCH = 12;

function report(error) { $('error').textContent = error ? String(error) : ''; }
async function command(name, args) {
  report('');
  try { return await call(name, args); }
  catch (error) { report(error); throw error; }
}
function fmt(seconds) {
  const n = Math.abs(seconds);
  return `${seconds < 0 ? '−' : ''}${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
}

const refresh = createRefresh(() => call('get_state'), (s) => {
  const deckChanged = state?.deck_id !== s.deck_id, pageChanged = state?.page !== s.page;
  const settingsChanged = state?.target_seconds !== s.target_seconds || state?.notes_font_px !== s.notes_font_px;
  const noteChanged = state?.note !== s.note;
  state = s;
  if (deckChanged) {
    drafts.clear();
    overviewStart = 1;
    $('title').textContent = s.title || 'PDF Presenter';
    for (const id of ['previous', 'next-button', 'go', 'jump', 'overview-toggle', 'notes', 'save-note']) {
      $(id).disabled = s.page == null;
    }
  }
  if (deckChanged || pageChanged) {
    $('counter').textContent = s.page == null ? 'No deck' : `${s.page} / ${s.page_count}`;
    $('jump').max = s.page_count || 1;
    $('jump').value = s.page ?? '';
    noteKey = `${s.deck_id}:${s.page}`;
    $('notes').value = drafts.get(noteKey) ?? s.note;
    $('note-status').textContent = drafts.has(noteKey) ? 'Unsaved draft' : '';
    void current(s.deck_id, s.page);
    void next(s.deck_id, s.next_page);
    if (!$('overview').hidden) {
      if (deckChanged) renderOverview();
      else updateOverviewSelection();
    }
  }
  if (noteChanged && !drafts.has(noteKey)) $('notes').value = s.note;
  setText('output', s.blank ? 'Audience output: black' : s.frozen ? 'Audience output: frozen' : s.page ? 'Audience output: live' : 'No slide');
  setText('elapsed', fmt(s.elapsed_seconds));
  setText('remaining', fmt(s.remaining_seconds));
  setText('slide-time', fmt(s.slide_seconds));
  updateSlideTarget(s);
  setText('status', { normal: s.timer_running ? 'Timer running' : 'Timer stopped', low: 'One minute or less', over: 'Over time' }[s.time_status]);
  $('status').className = s.time_status === 'normal' ? 'cue' : 'warning';
  setText('pause', s.timer_running ? 'Pause timer' : 'Start timer');
  $('blank').setAttribute('aria-pressed', s.blank);
  $('freeze').setAttribute('aria-pressed', s.frozen);
  if (settingsChanged) {
    $('duration').value = s.target_seconds / 60;
    $('font').value = s.notes_font_px;
    $('notes').style.fontSize = `${s.notes_font_px}px`;
  }
  updatePdfNavigation(s);
});
function setText(id, text) { if ($(id).textContent !== text) $(id).textContent = text; }
async function intent(type, extra = {}, deckId) {
  const args = { intent: { type, ...extra } };
  if (deckId !== undefined) args.deckId = deckId;
  try { await command('dispatch', args); await refresh(); }
  catch { /* Shown by command(). */ }
}
function updateOverviewSelection() {
  for (const button of $('thumbnails').children) {
    button.setAttribute('aria-current', Number(button.dataset.page) === state.page ? 'page' : 'false');
  }
}
function renderOverview() {
  for (const clear of thumbnails.splice(0)) void clear(null, null);
  $('thumbnails').replaceChildren();
  if ($('overview').hidden || !state?.page_count) return;
  const end = Math.min(overviewStart + BATCH - 1, state.page_count);
  $('overview-range').textContent = `Slides ${overviewStart}–${end} of ${state.page_count}`;
  $('overview-previous').disabled = overviewStart === 1;
  $('overview-next').disabled = end === state.page_count;
  for (let page = overviewStart; page <= end; page++) {
    const button = document.createElement('button'), img = document.createElement('img');
    button.type = 'button'; button.dataset.page = page;
    img.alt = ''; img.hidden = true;
    button.append(img, `Slide ${page}`);
    button.onclick = () => intent('jump', { page });
    $('thumbnails').append(button);
    const slot = createImageSlot(img, report);
    thumbnails.push(slot);
    void slot(state.deck_id, page);
  }
  updateOverviewSelection();
}

$('open').onclick = async () => {
  if (drafts.size && !window.confirm('Open another PDF and discard unsaved notes?')) return;
  try { await command('open_pdf'); await refresh(); } catch { /* Shown by command(). */ }
};
$('previous').onclick = () => intent('previous');
$('next-button').onclick = () => intent('next');
$('go').onclick = () => { if ($('jump').reportValidity() && $('jump').value) void intent('jump', { page: $('jump').valueAsNumber }); };
$('jump').onkeydown = (e) => { if (e.key === 'Enter') $('go').click(); };
for (const b of document.querySelectorAll('[data-intent]')) b.onclick = () => intent(b.dataset.intent);
for (const b of document.querySelectorAll('[data-window]')) b.onclick = async () => {
  try { await command('audience_window', { action: b.dataset.window }); }
  catch { /* Shown by command(). */ }
};
$('pause').onclick = () => intent('toggle_timer');
$('reset').onclick = () => intent('reset_timer');
$('duration').onchange = () => { if ($('duration').reportValidity() && $('duration').value) void intent('set_target', { seconds: $('duration').valueAsNumber * 60 }); };
$('font').onchange = () => intent('set_notes_font', { pixels: $('font').valueAsNumber });
$('notes').oninput = () => { drafts.set(noteKey, $('notes').value); $('note-status').textContent = 'Unsaved draft'; };
$('save-note').onclick = async () => {
  const { deck_id: deckId, page } = state, key = noteKey, text = $('notes').value;
  $('save-note').disabled = true;
  try {
    await command('save_note', { deckId, page, text });
    if (drafts.get(key) === text) drafts.delete(key);
    if (noteKey === key && !drafts.has(key)) $('note-status').textContent = 'Saved';
  } catch { /* Shown by command(). */ }
  finally { $('save-note').disabled = state.page == null; }
};
$('overview-toggle').onclick = () => {
  const open = $('overview').hidden;
  $('overview').hidden = !open;
  $('overview-toggle').setAttribute('aria-expanded', open);
  $('overview-toggle').textContent = open ? 'Hide overview' : 'Show overview';
  if (open) overviewStart = Math.floor((state.page - 1) / BATCH) * BATCH + 1;
  renderOverview();
};
$('overview-previous').onclick = () => { overviewStart -= BATCH; renderOverview(); };
$('overview-next').onclick = () => { overviewStart += BATCH; renderOverview(); };

const shortcutAction = initShortcuts($('shortcut-settings'));
const mac = /Mac/.test(navigator.userAgentData?.platform ?? navigator.platform);
window.addEventListener('keydown', (event) => {
  if (!event.defaultPrevented && !event.altKey && !event.shiftKey &&
      (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && event.key.toLowerCase() === 'o') {
    event.preventDefault();
    if (!event.repeat) $('open').click();
    return;
  }
  if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented || event.isComposing || !state?.page ||
      (event.shiftKey && !/^[a-z]$/i.test(event.key)) ||
      event.target.closest?.('input, textarea, select, [contenteditable], #layout-editor, #layout-toggle, #shortcut-settings') ||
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
function clock() { $('clock').textContent = new Date().toLocaleTimeString(); }
clock();
subscribe(refresh).catch(report).then(refresh);
setInterval(() => { clock(); void refresh(); }, 1000);
