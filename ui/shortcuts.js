export const SHORTCUTS_KEY = 'pdfpresent.shortcuts.v1';
const FILE = { open: 'O', save_project: 'S' };
export const defaultShortcuts = (mac = false) => ({
  previous: '', next: '', first: '', last: '', toggle_blank: 'B', toggle_freeze: 'F',
  open: `${mac ? 'Meta' : 'Ctrl'}+O`, save_project: `${mac ? 'Meta' : 'Ctrl'}+S`,
  back: '', overview: '', outline: '', toggle_timer: '', reset_timer: '',
  audience_toggle: '', audience_fullscreen: '', audience_swap: '',
});

const NAMES = { previous: 'Previous', next: 'Next', first: 'First slide', last: 'Last slide', toggle_blank: 'Black screen', toggle_freeze: 'Freeze slide',
  open: 'Open', save_project: 'Save Project', back: 'Back to previous slide', overview: 'Slide overview', outline: 'PDF outline',
  toggle_timer: 'Start / pause / resume timer', reset_timer: 'Reset timer',
  audience_toggle: 'Show / hide audience window', audience_fullscreen: 'Toggle audience fullscreen', audience_swap: 'Swap displays' };
// Built-in keys always work without modifiers and cannot be rebound.
const fixed = { ArrowLeft: 'previous', PageUp: 'previous', ArrowRight: 'next', PageDown: 'next', Space: 'next', Home: 'first', End: 'last' };
const MODS = ['Ctrl', 'Alt', 'Shift', 'Meta'];
const reserved = new Set(['Escape', 'Tab', 'Shift+Tab', 'Backspace', 'Delete']);
const SYMBOLS = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', PageUp: 'PgUp', PageDown: 'PgDn' };

function keyName(event) {
  if (event.key === ' ') return 'Space';
  if (event.key === '+') return 'Plus';
  // Alt/Option turns letters into symbols on macOS, so name those by physical key.
  const code = /^(?:Key([A-Z])|Digit(\d))$/.exec(event.code ?? '');
  if (code && (event.altKey || event.key.length !== 1)) return code[1] ?? code[2];
  if (event.key.length === 1) return event.key.toUpperCase();
  return ['Dead', 'Unidentified', 'Process'].includes(event.key) ? null : event.key;
}

/** Canonical combo such as `Ctrl+Shift+N`, or null for a lone modifier. */
export function comboFromEvent(event) {
  if (['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'CapsLock'].includes(event.key)) return null;
  const key = keyName(event);
  if (!key) return null;
  return [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Meta', key].filter(Boolean).join('+');
}

const isCombo = (value) => {
  const parts = value.split('+'), key = parts.pop();
  const order = parts.map(m => MODS.indexOf(m));
  return value.length <= 40 && !!key && !/\s/.test(key) && !MODS.includes(key) && order.every((o, i) => o >= 0 && (i === 0 || o > order[i - 1]));
};
const bindable = (combo) => !Object.hasOwn(fixed, combo) && !reserved.has(combo);

export function normalizeShortcuts(value, mac = false) {
  const defaults = defaultShortcuts(mac), out = {}, used = new Set();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaults;
  for (const action of Object.keys(defaults)) {
    // Actions added after a save keep their defaults.
    const stored = Object.hasOwn(value, action) ? value[action] : defaults[action];
    if (typeof stored !== 'string') return defaults;
    // Version 1 stored single lowercase letters or digits; file actions meant Ctrl/Cmd plus the letter.
    const key = /^[a-z0-9]$/.test(stored) ? (Object.hasOwn(FILE, action) ? `${mac ? 'Meta' : 'Ctrl'}+` : '') + stored.toUpperCase() : stored;
    if (key && (!isCombo(key) || !bindable(key) || used.has(key))) return defaults;
    if (key) used.add(key);
    out[action] = key;
  }
  return out;
}

export function formatCombo(combo, mac) {
  return combo.split('+').map(part => (mac || !['Ctrl', 'Alt', 'Shift', 'Meta'].includes(part) ? SYMBOLS[part] : null) ?? (part === 'Meta' ? 'Win' : part));
}

/** Label for a file-action combo such as `Ctrl+O` (`⌘O` on macOS), or '' when unbound. */
export const fileShortcutLabel = (combo, mac) => combo ? formatCombo(combo, mac).join(mac ? '' : '+') : '';

export function initShortcuts(root, storage, mac = false, keys = globalThis, onChange = () => {}) {
  const store = () => storage ?? globalThis.localStorage;
  let bindings = defaultShortcuts(mac), capturing = null;
  try { bindings = normalizeShortcuts(JSON.parse(store().getItem(SHORTCUTS_KEY)), mac); }
  catch { /* Optional storage. */ }

  const grid = root.querySelector('.shortcut-grid'), status = root.querySelector('[role="status"]');
  const chips = (keys) => keys.map(k => `<kbd>${k}</kbd>`).join('');
  const rows = {};
  grid.innerHTML = Object.entries(NAMES).map(([action, name]) => {
    const builtIn = Object.keys(fixed).filter(k => fixed[k] === action).map(k => formatCombo(k, mac).join(''));
    return `<div class="shortcut" data-action="${action}"><span class="shortcut-name" id="shortcut-${action}">${name}</span>
      <span class="keys" title="Built-in keys">${chips(builtIn)}</span>
      <span class="binding" id="shortcut-${action}-keys"></span>
      <button type="button" class="link" aria-labelledby="shortcut-${action}-edit shortcut-${action} shortcut-${action}-keys" id="shortcut-${action}-edit">Edit</button></div>`;
  }).join('');
  for (const row of grid.querySelectorAll('.shortcut')) rows[row.dataset.action] = row;

  function show(action) {
    const row = rows[action], editing = capturing === action;
    row.classList.toggle('capturing', editing);
    row.querySelector('.binding').innerHTML = editing ? '<span class="detail">Press keys…</span>'
      : bindings[action] ? chips(formatCombo(bindings[action], mac)) : '<span class="detail">None</span>';
    const edit = row.querySelector('button');
    edit.textContent = editing ? 'Cancel' : 'Edit';
    edit.setAttribute('aria-pressed', editing);
  }
  function save(message) {
    try { store().setItem(SHORTCUTS_KEY, JSON.stringify(bindings)); }
    catch { /* Optional storage. */ }
    status.textContent = message;
    onChange(bindings);
  }
  function stop(message = '') {
    const action = capturing;
    capturing = null;
    if (action) show(action);
    status.textContent = message;
  }
  function capture(event) {
    if (!capturing) return;
    if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) return stop();
    event.preventDefault();
    event.stopImmediatePropagation();
    const combo = comboFromEvent(event);
    if (!combo || event.repeat) return;
    const action = capturing;
    if (combo === 'Escape') return stop('Unchanged.');
    if (combo === 'Backspace' || combo === 'Delete') {
      bindings[action] = '';
      stop();
      return save(`${NAMES[action]} shortcut cleared.`);
    }
    const label = formatCombo(combo, mac).join(mac ? '' : '+');
    if (!bindable(combo)) { status.textContent = `${label} is built in; press another key.`; return; }
    const conflict = Object.keys(bindings).find(other => other !== action && bindings[other] === combo);
    if (conflict) { status.textContent = `${label} is already used by ${NAMES[conflict]}; press another key.`; return; }
    bindings[action] = combo;
    stop();
    save(`${NAMES[action]} set to ${label}.`);
  }
  keys.addEventListener?.('keydown', capture, true);

  for (const [action, row] of Object.entries(rows)) {
    const edit = row.querySelector('button');
    show(action);
    edit.onclick = () => {
      if (capturing === action) return stop('Unchanged.');
      stop();
      capturing = action;
      show(action);
      status.textContent = `Press the key or combination for ${NAMES[action]}. Esc cancels, Backspace clears.`;
    };
    edit.onblur = () => { if (capturing === action) stop(); };
  }
  root.querySelector('#shortcut-reset').onclick = () => {
    stop();
    bindings = defaultShortcuts(mac);
    for (const action in rows) show(action);
    save('Shortcuts reset.');
  };

  onChange(bindings);
  return (event) => {
    const combo = comboFromEvent(event);
    if (!combo) return null;
    if (Object.hasOwn(fixed, combo)) return fixed[combo];
    return Object.keys(bindings).find(action => bindings[action] === combo) ?? null;
  };
}
