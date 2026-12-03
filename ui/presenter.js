import { call, subscribe, createImageSlot, createRefresh } from './bridge.js';
const $ = (id) => document.getElementById(id);
const current = createImageSlot($('current')), next = createImageSlot($('next'));
let state = null, noteKey = '', drafts = new Map();
const refresh = createRefresh(() => call('get_state'), async (s) => {
  const changedDeck = state?.deck_id !== s.deck_id;
  state = s;
  $('title').textContent = s.title || 'PDF Presenter';
  $('counter').textContent = s.page == null ? 'No deck' : `${s.page} / ${s.page_count}`;
  $('jump').max = s.page_count || 1; $('jump').value = s.page ?? '';
  $('blank-indicator').textContent = `Black: ${s.blank ? 'on' : 'off'}`;
  $('freeze-indicator').textContent = `Frozen: ${s.frozen ? 'on' : 'off'}`;
  $('output').textContent = s.blank ? 'Audience black' : 'Audience showing slide';
  $('elapsed').textContent = fmt(s.elapsed_seconds); $('remaining').textContent = fmt(s.remaining_seconds);
  $('slide-time').textContent = fmt(s.slide_seconds); $('status').textContent = s.time_status;
  $('status').className = s.time_status === 'normal' ? 'cue' : 'warning';
  $('pause').textContent = s.timer_running ? 'Pause timer' : 'Start timer';
  $('duration').value = Math.round(s.target_seconds / 60); $('font').value = s.notes_font_px;
  if (changedDeck) { drafts.clear(); noteKey = ''; }
  const key = `${s.deck_id}:${s.page}`;
  if (key !== noteKey) {
    noteKey = key; savedText = s.note || '';
    $('notes').value = drafts.has(key) ? drafts.get(key) : savedText;
    $('note-status').textContent = drafts.has(key) ? 'Unsaved draft' : '';
  }
  $('notes').disabled = s.page == null; $('save-note').disabled = s.page == null;
  await Promise.all([current(s.blank ? null : s.deck_id, s.blank ? null : s.page), next(s.blank ? null : s.deck_id, s.blank ? null : s.next_page)]);
  if ($('overview').hidden === false) await renderOverview();
});
function fmt(n) { if (n == null) return '—'; const sign = n < 0 ? '-' : '', a = Math.abs(n); return `${sign}${String(Math.floor(a / 60)).padStart(2,'0')}:${String(a % 60).padStart(2,'0')}`; }
async function intent(type, extra = {}) { await call('dispatch', { intent: { type, ...extra } }); await refresh(); }
async function renderOverview() {
  const box = $('overview'); box.replaceChildren();
  if (!state?.page_count) return;
  for (let first = 1; first <= state.page_count; first += 12) {
    const last = Math.min(first + 11, state.page_count), page = first;
    const group = document.createElement('section'); group.setAttribute('aria-label', `Slides ${first} to ${last}`);
    for (let p = first; p <= last; p++) {
      const button = document.createElement('button'), img = document.createElement('img');
      button.type = 'button'; button.setAttribute('aria-current', String(p === state.page)); img.alt = `Slide ${p}`;
      button.append(img, document.createTextNode(String(p))); button.addEventListener('click', () => intent('jump', { page: p }));
      group.append(button); createImageSlot(img)(state.deck_id, p);
    }
    box.append(group);
  }
}
$('open').onclick = () => call('open_pdf').then(refresh).catch(console.error);
$('previous').onclick = () => intent('previous'); $('next-button').onclick = () => intent('next'); $('go').onclick = () => intent('jump', { page: Number($('jump').value) });
$('jump').onkeydown = (e) => { if (e.key === 'Enter') $('go').click(); };
document.querySelectorAll('[data-intent]').forEach((b) => b.onclick = () => intent(b.dataset.intent));
document.querySelectorAll('[data-window]').forEach((b) => b.onclick = () => call('audience_window', { action: b.dataset.window }).catch(console.error));
$('pause').onclick = () => intent('toggle_timer'); $('reset').onclick = () => intent('reset_timer');
$('duration').onchange = () => intent('set_target', { seconds: Math.max(60, Math.min(86400, Number($('duration').value) * 60)) });
$('font').onchange = () => intent('set_notes_font', { pixels: Number($('font').value) });
$('notes').oninput = () => { drafts.set(noteKey, $('notes').value); $('note-status').textContent = 'Unsaved draft'; };
$('save-note').onclick = async () => { if (!state || noteKey !== `${state.deck_id}:${state.page}`) return; const text = $('notes').value; try { await call('save_note', { deckId: state.deck_id, page: state.page, text }); savedText = text; drafts.delete(noteKey); $('note-status').textContent = 'Saved'; await refresh(); } catch (e) { $('note-status').textContent = String(e); } };
$('overview-toggle').onclick = async () => { $('overview').hidden = !$('overview').hidden; $('overview-toggle').textContent = $('overview').hidden ? 'Show overview' : 'Hide overview'; if (!$('overview').hidden) await renderOverview(); };
window.addEventListener('keydown', (e) => { if (e.altKey || e.ctrlKey || e.metaKey || e.target.matches('input,textarea,button,select,[contenteditable=true]')) return; const map = { ArrowLeft:'previous', PageUp:'previous', ArrowRight:'next', PageDown:'next', ' ':'next', Home:'jump-first', End:'jump-last', b:'toggle_blank', B:'toggle_blank', f:'toggle_freeze', F:'toggle_freeze' }; const action = map[e.key]; if (!action) { if (/^[0-9]$/.test(e.key)) $('jump').focus(); return; } e.preventDefault(); if (action === 'jump-first') intent('jump',{page:1}); else if (action === 'jump-last') intent('jump',{page:state?.page_count}); else intent(action); });
setInterval(() => { $('clock').textContent = new Date().toLocaleTimeString(); }, 1000);
subscribe(() => refresh()).catch(console.error); refresh(); setInterval(refresh, 1000);
