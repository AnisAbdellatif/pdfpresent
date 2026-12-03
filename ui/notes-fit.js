export function initNotesFit(notes, toggle, sliders, limit) {
  const key = 'pdfpresent.notes-auto-fit';
  let maxFont = Number(limit.value);
  try {
    toggle.checked = localStorage.getItem(key) !== 'false';
    const saved = Number(localStorage.getItem(`${key}.max-font`));
    if (Number.isInteger(saved) && saved >= Number(limit.min) && saved <= Number(limit.max)) maxFont = saved;
  } catch { /* Optional storage. */ }
  limit.value = maxFont;
  limit.onchange = () => {
    if (limit.reportValidity()) {
      maxFont = limit.valueAsNumber;
      try { localStorage.setItem(`${key}.max-font`, maxFont); } catch { /* Optional storage. */ }
      fit();
    } else limit.value = maxFont;
  };

  function fit() {
    notes.classList.toggle('auto-fit', toggle.checked);
    limit.closest('label').hidden = !toggle.checked;
    for (const slider of sliders) slider.closest('label').hidden = toggle.checked;
    for (const slider of sliders) slider.disabled = toggle.checked;
    if (!toggle.checked || !notes.value?.trim() || !notes.clientHeight) {
      notes.style.fontSize = '';
      return;
    }
    // shortcut: notes that overflow at 1 px are clipped; turn off Auto-fit to edit them.
    let min = 1, max = Math.min(maxFont, notes.clientHeight);
    while (min < max) {
      const size = Math.ceil((min + max) / 2);
      notes.style.fontSize = `${size}px`;
      if (notes.scrollHeight <= notes.clientHeight && notes.scrollWidth <= notes.clientWidth) min = size;
      else max = size - 1;
    }
    notes.style.fontSize = `${min}px`;
    notes.scrollTop = notes.scrollLeft = 0;
  }

  toggle.onchange = () => {
    try { localStorage.setItem(key, toggle.checked); } catch { /* Optional storage. */ }
    fit();
  };
  new ResizeObserver(() => { if (toggle.checked) fit(); }).observe(notes);
  fit();
  return fit;
}
