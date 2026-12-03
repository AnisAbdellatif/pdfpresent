export function initSlideTarget(form, submit, fmt) {
  const input = form.querySelector('input'), save = form.querySelector('button');
  const readout = form.querySelector('#slide-target-readout');
  const pending = new Set();
  let state, key = null;

  function updateControls() {
    input.disabled = save.disabled = key === null || pending.has(key);
  }

  form.onsubmit = async (event) => {
    event.preventDefault();
    const saving = key;
    if (saving === null || pending.has(saving) || !input.reportValidity()) return;
    const seconds = input.value === '' ? null : input.valueAsNumber;
    if (seconds !== null && (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400)) return;
    const { deck_id, page } = state;
    pending.add(saving);
    updateControls();
    try { await submit({ deck_id, page, seconds }); }
    finally {
      pending.delete(saving);
      // A dropped or failed save reverts the field; a saved one was already re-synced by the refresh.
      if (key === saving) { input.value = state?.slide_target_seconds ?? ''; updateControls(); }
    }
  };

  return (s) => {
    const nextKey = s.deck_id == null || s.page == null ? null : `${s.deck_id}:${s.page}`;
    if (key !== nextKey || state?.slide_target_seconds !== s.slide_target_seconds) {
      input.value = s.slide_target_seconds ?? '';
    }
    key = nextKey;
    state = s;
    updateControls();

    const remaining = s.slide_target_remaining_seconds;
    const text = remaining == null ? 'No slide target'
      : remaining === 0 ? 'Slide target reached'
        : remaining > 0 ? `${fmt(remaining)} left on slide`
          : `${fmt(-remaining)} over slide target`;
    if (readout.textContent !== text) readout.textContent = text;
  };
}
