import { defaultLayout, normalizeLayout, loadLayout, saveLayout, isDefaultLayout } from './layout.js';

const NAMES = { current: 'Current slide', next: 'Next slide', notes: 'Speaker notes', timing: 'Timing' };
const WIDTHS = [[1, '1/4'], [2, '1/2'], [3, '3/4'], [4, 'Full']];
const HEIGHTS = [['auto', 'Auto'], ['short', 'Short'], ['tall', 'Tall']];
const VIEW_KEY = 'pdf-presenter-next.presenter-view.v1';
const presets = ['standard', 'focus', 'custom'];
const placements = ['audience', 'timer'];

export function viewPreference(value, fallback = 'standard') {
  return {
    preset: presets.includes(value?.preset) ? value.preset : fallback,
    audience: value?.audience === 'pinned' ? 'pinned' : 'popup',
    timer: value?.timer === 'pinned' ? 'pinned' : 'popup',
  };
}

export function dialogControls(dialog, trigger, close) {
  function dismiss() {
    if (!dialog.open) return;
    dialog.close();
    trigger.setAttribute('aria-expanded', false);
    trigger.focus();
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
const options = (list) => list.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');

export function initLayoutEditor() {
  const $ = (id) => document.getElementById(id);
  const main = document.querySelector('main'), panel = $('layout-editor'), trigger = $('layout-toggle'), list = $('layout-rows');
  const nodes = { nav: main.querySelector(':scope > nav'), rail: $('focus-rail'), empty: $('empty-state') };
  for (const id in NAMES) nodes[id] = main.querySelector(`[data-widget="${id}"]`);
  const baseOrder = ['empty', 'nav', 'current', 'next', 'notes', 'timing', 'rail'].map(id => nodes[id]);
  const audienceControls = $('audience-controls');
  let layout = loadLayout();
  const fallback = isDefaultLayout(layout) ? 'standard' : 'custom';
  let view = viewPreference(null, fallback);
  try { view = viewPreference(JSON.parse(localStorage.getItem(VIEW_KEY)), fallback); } catch { /* Optional storage. */ }

  const editor = dialogControls(panel, trigger, $('layout-close'));
  const popups = {};
  for (const key of placements) {
    const dialog = $(`${key}-dialog`), button = $(`${key}-trigger`);
    const popup = popups[key] = dialogControls(dialog, button, $(`${key}-close`));
    button.onclick = () => {
      if (view[key] === 'pinned') {
        $(key === 'audience' ? 'audience-toggle' : 'pause').focus();
      } else if (dialog.open) {
        popup.dismiss();
      } else {
        popups[key === 'audience' ? 'timer' : 'audience'].dismiss();
        popup.open();
        $(`${key}-close`).focus();
      }
    };
  }
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || panel.open || $('overview').open || $('discard-dialog').open) return;
    for (const key of placements) {
      if (!$(`${key}-dialog`).open) continue;
      event.preventDefault();
      popups[key].dismiss();
    }
  });
  function updateView(next) {
    view = viewPreference(next);
    try { localStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch { /* Optional storage. */ }
  }

  const rows = new Map();
  for (const { id } of defaultLayout()) {
    const n = NAMES[id], row = document.createElement('div');
    row.className = 'layout-row'; row.dataset.id = id;
    row.setAttribute('role', 'group'); row.setAttribute('aria-label', n);
    row.innerHTML = `<strong>${n}</strong>
      <label><input type="checkbox" data-k="visible" aria-label="${n} visible"> Visible</label>
      <button type="button" data-move="-1" aria-label="Move ${n} earlier">Earlier</button>
      <button type="button" data-move="1" aria-label="Move ${n} later">Later</button>
      <label>Width <select data-k="width" aria-label="${n} width">${options(WIDTHS)}</select></label>
      <label>Height <select data-k="height" aria-label="${n} height">${options(HEIGHTS)}</select></label>`;
    rows.set(id, row);
  }

  // Only moves nodes that are out of place, so unrelated edits leave the DOM alone.
  const place = (parent, order) => order.forEach((n, i) => {
    if (parent.children[i] !== n) parent.insertBefore(n, parent.children[i] ?? null);
  });

  function render() {
    const { preset } = view, custom = preset === 'custom', focus = preset === 'focus';
    document.body.dataset.layout = preset;
    main.classList.toggle('custom', custom);
    nodes.rail.hidden = !focus;
    for (const key of placements) {
      const button = $(`${key}-trigger`);
      button.hidden = !focus;
      if (!focus || view[key] === 'pinned') {
        popups[key].dismiss();
        button.removeAttribute('aria-expanded');
        button.removeAttribute('aria-haspopup');
      } else {
        button.setAttribute('aria-haspopup', 'dialog');
        button.setAttribute('aria-expanded', $(`${key}-dialog`).open);
      }
    }
    const audienceSummary = $('audience-summary');
    const audienceParent = !focus ? $('nav-audience-slot') : view.audience === 'pinned' ? nodes.rail : $('audience-dialog-slot');
    const summaryParent = focus ? audienceParent : $('status-band');
    if (audienceSummary.parentElement !== summaryParent) summaryParent.prepend(audienceSummary);
    if (audienceControls.parentElement !== audienceParent) audienceParent.append(audienceControls);
    if (focus) {
      const pinned = [nodes.current, nodes.next];
      if (view.audience === 'pinned') pinned.push(audienceSummary, audienceControls);
      if (view.timer === 'pinned') pinned.push(nodes.timing);
      else if (nodes.timing.parentElement !== $('timer-dialog-slot')) $('timer-dialog-slot').append(nodes.timing);
      place(nodes.rail, pinned);
      place(main, [nodes.empty, nodes.rail, nodes.notes, nodes.nav]);
    } else {
      place(main, custom ? [nodes.empty, nodes.nav, ...layout.map(l => nodes[l.id]), nodes.rail] : baseOrder);
    }
    $('layout-custom').hidden = !custom;
    $('layout-placement').hidden = !focus;
    for (const button of panel.querySelectorAll('[data-preset]')) button.setAttribute('aria-pressed', preset === button.dataset.preset);
    for (const button of panel.querySelectorAll('[data-placement]')) button.setAttribute('aria-pressed', view[button.dataset.placement] === button.dataset.value);
    place(list, layout.map((l) => rows.get(l.id)));
    layout.forEach((l, i) => {
      const n = nodes[l.id], row = rows.get(l.id), [up, down] = row.querySelectorAll('[data-move]');
      n.hidden = custom && !l.visible; n.style.setProperty('--span', l.width); n.dataset.height = custom ? l.height : 'auto';
      row.querySelector('[data-k=visible]').checked = l.visible;
      row.querySelector('[data-k=width]').value = l.width;
      row.querySelector('[data-k=height]').value = l.height;
      up.setAttribute('aria-disabled', i === 0);
      down.setAttribute('aria-disabled', i === layout.length - 1);
    });
    $('layout-hint').hidden = layout.some((l) => l.visible);
  }
  function update(next, message = '') {
    layout = normalizeLayout(next);
    saveLayout(layout);
    render();
    $('layout-live').textContent = message;
  }
  trigger.onclick = () => {
    for (const key of placements) popups[key].dismiss();
    editor.open(true);
  };
  panel.addEventListener('change', (e) => {
    const { k } = e.target.dataset, id = e.target.closest('.layout-row')?.dataset.id;
    if (!k || !id) return;
    const v = k === 'visible' ? e.target.checked : k === 'width' ? Number(e.target.value) : e.target.value;
    update(layout.map((l) => (l.id === id ? { ...l, [k]: v } : l)));
  });
  panel.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (button?.id === 'layout-reset') {
      updateView(null);
      update(defaultLayout(), 'Layout reset');
      return;
    }
    if (presets.includes(button?.dataset.preset)) {
      updateView({ ...view, preset: button.dataset.preset });
      render();
      return;
    }
    if (placements.includes(button?.dataset.placement)) {
      const { placement, value } = button.dataset;
      updateView({ ...view, [placement]: value });
      render();
      return;
    }
    if (!button?.dataset.move || button.getAttribute('aria-disabled') === 'true') return;
    const id = button.closest('.layout-row').dataset.id, i = layout.findIndex((l) => l.id === id), j = i + Number(button.dataset.move);
    const next = layout.slice();
    [next[i], next[j]] = [next[j], next[i]];
    update(next, `${NAMES[id]} moved ${j < i ? 'earlier' : 'later'}, position ${j + 1} of ${next.length}`);
    button.focus(); // moving the row in the DOM drops focus
  });
  render();
}
