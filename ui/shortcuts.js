export const SHORTCUTS_KEY = 'pdfpresent.shortcuts.v1';
const originalDefaults = { previous: '', next: '', first: '', last: '', toggle_blank: 'b', toggle_freeze: 'f' };
export const defaultShortcuts = () => ({
  ...originalDefaults, ...fileDefaults,
  back: '', overview: '', outline: '', toggle_timer: '', reset_timer: '',
  audience_toggle: '', audience_fullscreen: '', audience_swap: '',
});

const fixed = {
  ArrowLeft: 'previous', PageUp: 'previous', ArrowRight: 'next', PageDown: 'next', ' ': 'next', Home: 'first', End: 'last',
};
const choices = ['', ...'abcdefghijklmnopqrstuvwxyz0123456789'];
const fileDefaults = { open: 'o', save_project: 's' };
const isFileAction = action => Object.hasOwn(fileDefaults, action);
const fileChoices = choices.filter(key => !['a', 'c', 'q', 'v', 'w', 'x', 'y', 'z'].includes(key));
const choicesFor = action => isFileAction(action) ? fileChoices : choices;

export function fileShortcutLabel(key, mac) {
  return key ? `${mac ? '⌘' : 'Ctrl+'}${key.toUpperCase()}` : '';
}

export function normalizeShortcuts(value) {
  const defaults = defaultShortcuts(), out = {}, used = new Set();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaults;
  for (const action of Object.keys(defaults)) {
    const key = Object.hasOwn(value, action) ? value[action] : Object.hasOwn(originalDefaults, action) ? undefined : defaults[action];
    if (!choicesFor(action).includes(key)) return defaults;
    const chord = isFileAction(action) ? `mod+${key}` : key;
    if (key && used.has(chord)) return defaults;
    if (key) used.add(chord);
    out[action] = key;
  }
  return out;
}

export function initShortcuts(root, storage, mac = false, onChange = () => {}) {
  let bindings = defaultShortcuts();
  try { bindings = normalizeShortcuts(JSON.parse((storage ?? globalThis.localStorage).getItem(SHORTCUTS_KEY))); }
  catch { /* Defaults still work when storage is unavailable. */ }

  const selects = [...root.querySelectorAll('select[data-action]')];
  const status = root.querySelector('[role="status"]');
  function update(message) {
    try { (storage ?? globalThis.localStorage).setItem(SHORTCUTS_KEY, JSON.stringify(bindings)); }
    catch { /* Keep in-memory edits even if storage is unavailable. */ }
    status.textContent = message;
    onChange(bindings);
  }

  for (const select of selects) {
    const { action } = select.dataset;
    const label = key => isFileAction(action) ? fileShortcutLabel(key, mac) : key.toUpperCase();
    select.innerHTML = choicesFor(action).map(key => `<option value="${key}">${label(key) || 'None'}</option>`).join('');
    select.value = bindings[action];
    select.onchange = () => {
      const key = select.value;
      const conflict = key && selects.find(({ dataset: other }) => other.action !== action &&
        isFileAction(other.action) === isFileAction(action) && bindings[other.action] === key);
      if (conflict) {
        select.value = bindings[action];
        status.textContent = `${label(key)} is already used by ${conflict.labels[0].textContent}.`;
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

  onChange(bindings);
  return (key, modified = false) => {
    if (!modified && Object.hasOwn(fixed, key)) return fixed[key];
    if (key.length !== 1 || !/[a-z0-9]/i.test(key)) return null;
    return Object.keys(bindings).find(action => isFileAction(action) === modified && bindings[action] === key.toLowerCase()) ?? null;
  };
}
