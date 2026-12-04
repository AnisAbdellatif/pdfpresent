// Custom layout: widgets placed on a COLS x ROWS grid (0-based x/y, size in cells), never overlapping.
export const LAYOUT_KEY = 'pdfpresent.custom-layouts.v1';
export const COLS = 12, ROWS = 8, MIN = { w: 2, h: 1 }, MAX_SAVED = 20, MAX_NAME = 40;
export const WIDGETS = ['current', 'next', 'notes', 'timing', 'audience', 'position', 'time'];
const SIZES = { current: [6, 5], next: [3, 3], notes: [6, 4], timing: [3, 3], audience: [4, 3], position: [3, 2], time: [3, 2] };

export const defaultCells = () => ({
  current: { x: 0, y: 0, w: 6, h: 5 }, next: { x: 6, y: 0, w: 3, h: 3 }, timing: { x: 9, y: 0, w: 3, h: 3 },
  notes: { x: 6, y: 3, w: 6, h: 5 }, position: { x: 0, y: 5, w: 3, h: 3 }, time: { x: 3, y: 5, w: 3, h: 3 },
});

const isRect = (r) => ['x', 'y', 'w', 'h'].every(k => Number.isInteger(r?.[k])) &&
  r.x >= 0 && r.y >= 0 && r.w >= MIN.w && r.h >= MIN.h && r.x + r.w <= COLS && r.y + r.h <= ROWS;
const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** True when `rect` is inside the grid and overlaps no widget other than `id`. */
export const fits = (cells, id, rect) =>
  isRect(rect) && Object.entries(cells).every(([key, other]) => key === id || !overlaps(other, rect));

/** First free spot for `id`, at its usual size or shrunk to the smallest that fits; null if the grid is full. */
export function findSpot(cells, id) {
  const [width, height] = SIZES[id];
  for (let h = height; h >= MIN.h; h--) for (let w = width; w >= MIN.w; w--) {
    for (let y = 0; y + h <= ROWS; y++) for (let x = 0; x + w <= COLS; x++) {
      if (fits(cells, id, { x, y, w, h })) return { x, y, w, h };
    }
  }
  return null;
}

/** Unknown ids, bad rects and overlaps are dropped; anything that is not an object gives the default. */
export function normalizeCells(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaultCells();
  const out = {};
  for (const id of WIDGETS) {
    const r = value[id], rect = { x: r?.x, y: r?.y, w: r?.w, h: r?.h };
    if (fits(out, id, rect)) out[id] = rect;
  }
  return out;
}

export function normalizeStore(value) {
  const names = new Set(), saved = [];
  for (const item of Array.isArray(value?.saved) ? value.saved : []) {
    const name = typeof item?.name === 'string' ? item.name.trim().slice(0, MAX_NAME) : '';
    if (!name || names.has(name) || saved.length >= MAX_SAVED) continue;
    names.add(name);
    saved.push({ name, cells: normalizeCells(item.cells) });
  }
  return { cells: normalizeCells(value?.cells), saved };
}

export function loadStore(storage) {
  try {
    storage ??= globalThis.localStorage;
    return normalizeStore(JSON.parse(storage.getItem(LAYOUT_KEY)));
  } catch {
    return normalizeStore(null);
  }
}

export function saveStore(store, storage) {
  try {
    storage ??= globalThis.localStorage;
    storage.setItem(LAYOUT_KEY, JSON.stringify(normalizeStore(store)));
  } catch { /* preferences are best-effort; UI keeps in-memory state */ }
}
