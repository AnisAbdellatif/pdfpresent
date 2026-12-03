export const SHORTCUTS_KEY = 'pdf-presenter-next.shortcuts.v1';
export const defaultShortcuts = () => ({ previous: '', next: '', first: '', last: '', toggle_blank: 'b', toggle_freeze: 'f' });

const fixed = {
  ArrowLeft: 'previous', PageUp: 'previous', ArrowRight: 'next', PageDown: 'next', ' ': 'next', Home: 'first', End: 'last',
};
const choices = ['', ...'abcdefghijklmnopqrstuvwxyz0123456789'];
const options = choices.map(key => `<option value="${key}">${key.toUpperCase() || 'None'}</option>`).join('');

export function normalizeShortcuts(value) {
  const defaults = defaultShortcuts(), out = {}, used = new Set();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaults;
  for (const action of Object.keys(defaults)) {
    if (!Object.hasOwn(value, action)) return defaults;
    const key = value[action];
    if (!choices.includes(key) || used.has(key)) return defaults;
    if (key) used.add(key);
    out[action] = key;
  }
  return out;
}

export function initShortcuts(root, storage) {
  let bindings = defaultShortcuts();
  try { bindings = normalizeShortcuts(JSON.parse((storage ?? globalThis.localStorage).getItem(SHORTCUTS_KEY))); }
  catch { /* Defaults still work when storage is unavailable. */ }

  const selects = [...root.querySelectorAll('select[data-action]')];
  const status = root.querySelector('[role="status"]');
  function update(message) {
    try { (storage ?? globalThis.localStorage).setItem(SHORTCUTS_KEY, JSON.stringify(bindings)); }
    catch { /* Keep in-memory edits even if storage is unavailable. */ }
    status.textContent = message;
  }

  for (const select of selects) {
    const { action } = select.dataset;
    select.innerHTML = options;
    select.value = bindings[action];
    select.onchange = () => {
      const key = select.value;
      const conflict = key && selects.find(other => other !== select && bindings[other.dataset.action] === key);
      if (conflict) {
        select.value = bindings[action];
        status.textContent = `${key.toUpperCase()} is already used by ${conflict.labels[0].textContent}.`;
        return;
      }
      bindings[action] = key;
      update('Shortcut updated.');
    };
  }
  root.querySelector('#shortcut-reset').onclick = () => {
    bindings = defaultShortcuts();
    for (const select of selects) select.value = bindings[select.dataset.action];
    update('Shortcuts reset.');
  };

  return key => {
    if (Object.hasOwn(fixed, key)) return fixed[key];
    if (key.length !== 1 || !/[a-z0-9]/i.test(key)) return null;
    return Object.keys(bindings).find(action => bindings[action] === key.toLowerCase()) ?? null;
  };
}
