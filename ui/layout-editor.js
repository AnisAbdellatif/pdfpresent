import { defaultLayout, normalizeLayout, loadLayout, saveLayout, isDefaultLayout } from './layout.js';

const NAMES = { current: 'Current slide', next: 'Next slide', notes: 'Speaker notes', timing: 'Timing' };
const WIDTHS = [[1, '1/4'], [2, '1/2'], [3, '3/4'], [4, 'Full']];
const HEIGHTS = [['auto', 'Auto'], ['short', 'Short'], ['tall', 'Tall']];
const options = (list) => list.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');

export function initLayoutEditor() {
  const $ = (id) => document.getElementById(id);
  const main = document.querySelector('main'), panel = $('layout-editor'), trigger = $('layout-toggle'), list = $('layout-rows');
  const nodes = { nav: main.querySelector(':scope > nav'), overview: $('overview') };
  for (const id in NAMES) nodes[id] = main.querySelector(`[data-widget="${id}"]`);
  const baseOrder = ['current', 'next', 'nav', 'overview', 'notes', 'timing'].map((id) => nodes[id]);
  let layout = loadLayout();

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
    const custom = !isDefaultLayout(layout);
    main.classList.toggle('custom', custom);
    place(main, custom ? [nodes.nav, nodes.overview, ...layout.map((l) => nodes[l.id])] : baseOrder);
    place(list, layout.map((l) => rows.get(l.id)));
    layout.forEach((l, i) => {
      const n = nodes[l.id], row = rows.get(l.id), [up, down] = row.querySelectorAll('[data-move]');
      n.hidden = !l.visible; n.style.setProperty('--span', l.width); n.dataset.height = l.height;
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
  function setOpen(open) {
    panel.hidden = !open;
    trigger.setAttribute('aria-expanded', open);
  }

  trigger.onclick = () => setOpen(panel.hidden);
  panel.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault(); setOpen(false); trigger.focus();
  });
  panel.addEventListener('change', (e) => {
    const { k } = e.target.dataset, id = e.target.closest('.layout-row')?.dataset.id;
    if (!k || !id) return;
    const v = k === 'visible' ? e.target.checked : k === 'width' ? Number(e.target.value) : e.target.value;
    update(layout.map((l) => (l.id === id ? { ...l, [k]: v } : l)));
  });
  panel.addEventListener('click', (e) => {
    const button = e.target.closest('button');
    if (button?.id === 'layout-reset') return update(defaultLayout(), 'Layout reset');
    if (!button?.dataset.move || button.getAttribute('aria-disabled') === 'true') return;
    const id = button.closest('.layout-row').dataset.id, i = layout.findIndex((l) => l.id === id), j = i + Number(button.dataset.move);
    const next = layout.slice();
    [next[i], next[j]] = [next[j], next[i]];
    update(next, `${NAMES[id]} moved ${j < i ? 'earlier' : 'later'}, position ${j + 1} of ${next.length}`);
    button.focus(); // moving the row in the DOM drops focus
  });
  render();
}
