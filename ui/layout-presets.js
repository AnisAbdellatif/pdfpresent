// Ordered stable node keys for each built-in container; Custom stays in layout.js preferences.
export const PRESET_PLACEMENT = {
  standard: {
    'status-band': ['audience', 'position', 'time', 'timing'],
    workspace: ['current', 'next', 'notes', 'rail'],
    'focus-rail': [],
  },
  focus: {
    'status-band': ['position', 'time'],
    workspace: ['rail', 'notes'],
    'focus-rail': ['current', 'next', 'timing', 'audience'],
  },
};
