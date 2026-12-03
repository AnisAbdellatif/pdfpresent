export function initPdfNavigation({ call, jump }) {
  const $ = id => document.getElementById(id);
  const panel = $('outline'), toggle = $('outline-toggle'), list = $('outline-list');
  const button = $('outline-jump'), status = $('outline-status'), label = $('page-label');
  let deckId = null, result, loading = false;
  let desired = null, pending = false;

  function updateSelection() {
    const page = result?.entries[list.selectedIndex - 1]?.page;
    button.disabled = !Number.isInteger(page) || page < 1;
    return button.disabled ? null : page;
  }
  function option(text, disabled) {
    const row = document.createElement('option');
    row.textContent = text;
    row.disabled = disabled;
    list.append(row);
  }
  function resetOutline() {
    list.replaceChildren();
    option('Select a bookmark', true);
    list.selectedIndex = 0;
    list.disabled = true;
    status.textContent = '';
    updateSelection();
  }
  async function loadOutline() {
    if (panel.hidden || deckId == null || result || loading) return;
    const owner = deckId;
    loading = true;
    status.textContent = 'Loading outline…';
    try {
      const outline = await call('get_outline', { deckId: owner });
      if (deckId !== owner) return;
      result = outline;
      for (const { title, page, depth } of result.entries) {
        option('  '.repeat(depth) + title, page == null);
      }
      list.selectedIndex = 0;
      const hasDestinations = result.entries.some(row => row.page != null);
      list.disabled = !hasDestinations;
      status.textContent = [
        hasDestinations ? '' : 'No local bookmarks',
        result.truncated ? 'Outline limited to first 256 bookmarks' : '',
      ].filter(Boolean).join('. ');
    } catch (error) {
      if (deckId === owner) status.textContent = String(error);
    } finally {
      if (deckId === owner) loading = false;
    }
  }
  function samePair(a, b) {
    return a?.deckId === b?.deckId && a?.page === b?.page;
  }
  async function loadLabel() {
    if (pending || desired == null) return;
    const pair = desired;
    pending = true;
    try {
      const text = await call('get_page_label', pair);
      if (samePair(pair, desired)) label.textContent = text ?? '';
    } catch { /* The numeric counter remains available. */ }
    finally {
      pending = false;
      if (!samePair(pair, desired)) void loadLabel();
    }
  }

  resetOutline();
  function setOpen(open) {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    if (open) void loadOutline();
  }
  toggle.onclick = () => { if (deckId != null) setOpen(panel.hidden); };
  $('outline-close').onclick = () => { setOpen(false); toggle.focus?.(); };
  panel.onkeydown = event => { if (event.key === 'Escape') { event.stopPropagation(); $('outline-close').onclick(); } };
  list.ondblclick = () => button.onclick();
  list.onchange = updateSelection;
  button.onclick = () => {
    const page = updateSelection();
    if (page != null && deckId != null) return jump(page, deckId);
  };

  return ({ deck_id: nextDeck, page }) => {
    nextDeck ??= null;
    if (nextDeck !== deckId) {
      deckId = nextDeck;
      loading = false;
      result = undefined;
      toggle.disabled = deckId == null;
      resetOutline();
      void loadOutline();
    }
    const pair = deckId == null || page == null ? null : { deckId, page };
    if (samePair(pair, desired)) return;
    label.textContent = '';
    desired = pair;
    void loadLabel();
  };
}
