export const LAYOUT_KEY = 'pdf-presenter-next.presenter-layout.v1';
const DEFAULTS = [['current', 3], ['next', 1], ['notes', 3], ['timing', 1]];
const HEIGHTS = ['auto', 'short', 'tall'];

export const defaultLayout = () => DEFAULTS.map(([id, width]) => ({ id, visible: true, width, height: 'auto' }));

export function normalizeLayout(value) {
  const out = defaultLayout();
  if (!Array.isArray(value)) return out;
  const seen = new Set();
  const picked = [];
  for (const item of value) {
    const base = out.find(e => item && typeof item === 'object' && e.id === item.id);
    if (!base || seen.has(base.id)) continue;
    seen.add(base.id);
    picked.push({
      id: base.id,
      visible: typeof item.visible === 'boolean' ? item.visible : base.visible,
      width: Number.isInteger(item.width) && item.width >= 1 && item.width <= 4 ? item.width : base.width,
      height: HEIGHTS.includes(item.height) ? item.height : base.height,
    });
  }
  return [...picked, ...out.filter(e => !seen.has(e.id))];
}

export function loadLayout(storage) {
  try {
    storage ??= globalThis.localStorage;
    return normalizeLayout(JSON.parse(storage.getItem(LAYOUT_KEY)));
  } catch {
    return defaultLayout();
  }
}

export function saveLayout(layout, storage) {
  try {
    storage ??= globalThis.localStorage;
    storage.setItem(LAYOUT_KEY, JSON.stringify(normalizeLayout(layout)));
  } catch { /* preferences are best-effort; UI keeps in-memory state */ }
}

export const isDefaultLayout = layout =>
  JSON.stringify(normalizeLayout(layout)) === JSON.stringify(defaultLayout());
