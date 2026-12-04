import { WIDGETS, COLS, ROWS, MIN, MAX_SAVED, MAX_NAME, defaultCells, fits, findSpot, loadStore, saveStore } from './layout.js';
import { PRESET_PLACEMENT } from './layout-presets.js';

const NAMES = {
  current: 'Current slide', next: 'Next slide', notes: 'Speaker notes', timing: 'Timing',
  audience: 'Audience output', position: 'You are here', time: 'Time left',
};
const VIEW_KEY = 'pdfpresent.presenter-view.v1';
const presets = ['standard', 'focus', 'custom'];
const popupKeys = ['audience'];
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

export function viewPreference(value, fallback = 'standard') {
  return {
    preset: presets.includes(value?.preset) ? value.preset : fallback,
    audience: value?.audience === 'pinned' ? 'pinned' : 'popup',
  };
}

export function dialogControls(dialog, trigger, close) {
  function dismiss() {
    if (!dialog.open) return;
    dialog.close();
    trigger.setAttribute('aria-expanded', false);
    // A trigger inside a closed menu is hidden; return focus to the menu button instead.
    (trigger.closest('details:not([open])')?.querySelector('summary') ?? trigger).focus();
  }
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); dismiss(); });
  close.onclick = dismiss;
  return {
    dismiss,
    open(modal = false) {
      if (modal) dialog.showModal();
      else dialog.show();
      trigger.setAttribute('aria-expanded', true);
    },
  };
}

export function initLayoutEditor() {
  const $ = (id) => document.getElementById(id);
  const workspace = $('workspace'), panel = $('layout-editor'), trigger = $('layout-toggle'), toolbar = $('layout-toolbar');
  const nodes = {
    rail: $('focus-rail'), audience: $('audience-summary'),
    position: $('position-summary'), time: $('time-summary'),
  };
  for (const id of ['current', 'next', 'notes', 'timing']) nodes[id] = workspace.querySelector(`[data-widget="${id}"]`);
  const audienceControls = $('audience-controls');
  const store = loadStore();
  let view = viewPreference(null, 'standard'), editing = false;
  try { view = viewPreference(JSON.parse(localStorage.getItem(VIEW_KEY)), 'standard'); } catch { /* Optional storage. */ }

  const editor = dialogControls(panel, trigger, $('layout-close'));
  const popups = {};
  for (const key of popupKeys) {
    const dialog = $(`${key}-dialog`), button = $(`${key}-trigger`);
    const popup = popups[key] = dialogControls(dialog, button, $(`${key}-close`));
    button.onclick = () => {
      if (key === 'audience' && view.audience === 'pinned') {
        $('audience-toggle').focus();
      } else if (dialog.open) {
        popup.dismiss();
      } else {
        popup.open();
        $(`${key}-close`).focus();
      }
    };
  }
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || panel.open || $('overview').open || $('discard-dialog').open) return;
    for (const key of popupKeys) {
      if (!$(`${key}-dialog`).open) continue;
      event.preventDefault();
      popups[key].dismiss();
    }
  });
  function updateView(next) {
    view = viewPreference(next);
    try { localStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch { /* Optional storage. */ }
  }

  // Only moves nodes that are out of place, so unrelated edits leave the DOM alone.
  const place = (parent, order) => order.forEach((n, i) => {
    if (parent.children[i] !== n) parent.insertBefore(n, parent.children[i] ?? null);
  });
  const say = (message) => { $('layout-edit-status').textContent = message; $('layout-live').textContent = message; };
  const persist = (message = '') => { saveStore(store); render(); if (message) say(message); };

  // Edit mode puts an overlay on every widget: drag to move, corner to resize, ✕ or Delete to remove.
  const overlays = {};
  for (const id of WIDGETS) {
    const overlay = overlays[id] = document.createElement('div');
    overlay.className = 'edit-overlay'; overlay.tabIndex = 0; overlay.dataset.id = id;
    overlay.setAttribute('role', 'group');
    overlay.setAttribute('aria-label', `${NAMES[id]}. Arrow keys move, Shift and arrow keys resize, Delete removes.`);
    overlay.innerHTML = '<strong></strong><button type="button" class="edit-remove"></button><span class="edit-resize" aria-hidden="true"></span>';
    overlay.firstChild.textContent = NAMES[id];
    const remove = overlay.querySelector('.edit-remove');
    remove.textContent = '✕'; remove.title = remove.ariaLabel = `Remove ${NAMES[id]}`;
    remove.onclick = () => removeWidget(id);
    overlay.addEventListener('pointerdown', (e) => startDrag(e, id, overlay));
    overlay.addEventListener('keydown', (e) => keyEdit(e, id));
    nodes[id].append(overlay);
  }
  function removeWidget(id) {
    delete store.cells[id];
    persist(`${NAMES[id]} removed`);
    $('layout-add-menu').querySelector('summary').focus();
  }
  function startDrag(e, id, overlay) {
    if (e.button !== 0 || e.target.closest('.edit-remove')) return;
    const resize = !!e.target.closest('.edit-resize'), start = { ...store.cells[id] };
    const box = workspace.getBoundingClientRect(), style = getComputedStyle(workspace);
    const pitchX = (box.width + parseFloat(style.columnGap || 0)) / COLS, pitchY = (box.height + parseFloat(style.rowGap || 0)) / ROWS;
    overlay.setPointerCapture(e.pointerId);
    e.preventDefault();
    const move = (ev) => {
      const dx = Math.round((ev.clientX - e.clientX) / pitchX), dy = Math.round((ev.clientY - e.clientY) / pitchY);
      const next = resize
        ? { ...start, w: clamp(start.w + dx, MIN.w, COLS - start.x), h: clamp(start.h + dy, MIN.h, ROWS - start.y) }
        : { ...start, x: clamp(start.x + dx, 0, COLS - start.w), y: clamp(start.y + dy, 0, ROWS - start.h) };
      const ok = fits(store.cells, id, next);
      overlay.toggleAttribute('data-blocked', !ok);
      if (ok) { store.cells[id] = next; render(); }
    };
    const stop = () => {
      overlay.removeEventListener('pointermove', move);
      overlay.removeEventListener('pointerup', stop);
      overlay.removeEventListener('pointercancel', stop);
      overlay.removeAttribute('data-blocked');
      persist();
    };
    overlay.addEventListener('pointermove', move);
    overlay.addEventListener('pointerup', stop);
    overlay.addEventListener('pointercancel', stop);
  }
  function keyEdit(e, id) {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); removeWidget(id); return; }
    const arrow = ARROWS[e.key];
    if (!arrow) return;
    e.preventDefault();
    const c = store.cells[id], [dx, dy] = arrow;
    const next = e.shiftKey ? { ...c, w: c.w + dx, h: c.h + dy } : { ...c, x: c.x + dx, y: c.y + dy };
    if (fits(store.cells, id, next)) { store.cells[id] = next; persist(`${NAMES[id]}: column ${next.x + 1}, row ${next.y + 1}, ${next.w} by ${next.h}`); }
  }
  // Tell the CSS how much room each widget really has: size="sm" is compact, "xs" is a bare minimum readout.
  if (typeof ResizeObserver === 'function') {
    const fit = new ResizeObserver((entries) => {
      for (const { target: n } of entries) {
        const w = n.offsetWidth, h = n.offsetHeight;
        const tier = !w || !h ? null : w < 200 || h < 90 ? 'xs' : w < 340 || h < 170 ? 'sm' : null;
        if (tier) n.dataset.size = tier; else delete n.dataset.size;
        const ratio = w / h, shape = !w || !h ? null : ratio > 2.2 ? 'wide' : ratio < 0.9 ? 'tall' : ratio < 1.5 ? 'square' : null;
        if (shape) n.dataset.shape = shape; else delete n.dataset.shape;
      }
    });
    for (const id of WIDGETS) fit.observe(nodes[id]);
  }
  function setEditing(on) {
    editing = on && view.preset === 'custom';
    document.body.toggleAttribute('data-editing', editing);
    toolbar.hidden = !editing;
    if (editing) $('layout-done').focus();
    else say('');
  }

  function renderLists() {
    const missing = WIDGETS.filter((id) => !store.cells[id]), add = $('layout-add-list');
    add.replaceChildren(...(missing.length ? missing : [null]).map((id) => {
      const b = document.createElement('button');
      b.type = 'button';
      if (!id) { b.textContent = 'All widgets are on screen'; b.disabled = true; return b; }
      b.textContent = NAMES[id]; b.dataset.add = id;
      return b;
    }));
    const list = $('layout-saved');
    list.replaceChildren(...store.saved.map(({ name }) => {
      const li = document.createElement('li'), label = document.createElement('span');
      label.textContent = name;
      li.append(label, ...[['apply', 'Apply'], ['delete', 'Delete']].map(([action, text]) => {
        const b = document.createElement('button');
        b.type = 'button'; b.dataset.saved = action; b.dataset.name = name; b.textContent = text;
        b.setAttribute('aria-label', `${text} layout ${name}`);
        return b;
      }));
      return li;
    }));
    $('layout-saved-empty').hidden = store.saved.length > 0;
  }

  function render() {
    const { preset } = view, custom = preset === 'custom', focus = preset === 'focus';
    if (editing && !custom) setEditing(false);
    document.body.dataset.layout = preset;
    nodes.rail.hidden = !focus;
    const button = $('audience-trigger');
    button.hidden = !focus;
    // The top bar has no audience pop-up trigger; Notes focus always pins the audience summary.
    popups.audience.dismiss();
    button.removeAttribute('aria-expanded');
    button.removeAttribute('aria-haspopup');
    // Black/freeze stay in the shared top bar in every layout.
    if (audienceControls.parentElement !== $('nav-audience-slot')) $('nav-audience-slot').append(audienceControls);
    const placement = custom
      ? { 'status-band': [], workspace: [...WIDGETS, 'rail'], 'focus-rail': [] }
      : PRESET_PLACEMENT[preset];
    for (const id of ['focus-rail', 'workspace', 'status-band']) {
      place($(id), placement[id].map(key => nodes[key]));
    }
    $('layout-custom').hidden = !custom;
    $('layout-placement').hidden = true;
    for (const b of panel.querySelectorAll('[data-preset]')) b.setAttribute('aria-pressed', preset === b.dataset.preset);
    for (const id of WIDGETS) {
      const cell = store.cells[id], n = nodes[id];
      n.hidden = custom && !cell;
      if (!cell) continue;
      n.style.setProperty('--x', cell.x + 1);
      n.style.setProperty('--y', cell.y + 1);
      n.style.setProperty('--w', cell.w);
      n.style.setProperty('--h', cell.h);
    }
    renderLists();
  }

  trigger.onclick = () => {
    for (const key of popupKeys) popups[key].dismiss();
    editor.open(true);
  };
  $('layout-edit').onclick = () => { editor.dismiss(); setEditing(true); };
  $('layout-done').onclick = () => { setEditing(false); trigger.closest('details')?.querySelector('summary').focus(); };
  $('layout-default').onclick = () => { store.cells = defaultCells(); persist('Layout reset to the default arrangement'); };
  $('layout-add-list').addEventListener('click', (e) => {
    const id = e.target.dataset?.add;
    if (!id) return;
    const spot = findSpot(store.cells, id);
    if (!spot) { say('No room left: remove or shrink a widget first'); return; }
    store.cells[id] = spot;
    persist(`${NAMES[id]} added`);
    overlays[id].focus();
  });
  $('layout-save-as').onclick = () => {
    const name = $('layout-name').value.trim().slice(0, MAX_NAME), at = store.saved.findIndex((s) => s.name === name);
    if (!name) { say('Enter a name to save this layout'); $('layout-name').focus(); return; }
    if (at < 0 && store.saved.length >= MAX_SAVED) { say(`Up to ${MAX_SAVED} saved layouts: delete one first`); return; }
    const entry = { name, cells: structuredClone(store.cells) };
    if (at < 0) store.saved.push(entry); else store.saved[at] = entry;
    persist(`Saved layout “${name}”`);
  };
  panel.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (button?.id === 'layout-reset') {
      updateView(null);
      store.cells = defaultCells();
      persist('Layout reset');
      return;
    }
    if (presets.includes(button?.dataset.preset)) {
      updateView({ ...view, preset: button.dataset.preset });
      render();
      return;
    }
    if (button?.dataset.placement === 'audience') {
      updateView({ ...view, audience: button.dataset.value });
      render();
      return;
    }
    const entry = store.saved.find((s) => s.name === button?.dataset.name);
    if (!entry) return;
    if (button.dataset.saved === 'apply') {
      store.cells = structuredClone(entry.cells);
      persist(`Applied layout “${entry.name}”`);
    } else {
      store.saved.splice(store.saved.indexOf(entry), 1);
      persist(`Deleted layout “${entry.name}”`);
    }
  });
  render();
}
