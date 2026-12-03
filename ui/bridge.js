const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
export const call = (command, args) => invoke(command, args);
export const subscribe = (handler, event = 'presentation-changed') => listen(event, handler);
export function createImageSlot(image, onError = console.error, maxSide) {
  let generation = 0, url = null, key, displayedDeck, inflight, retries = 0, retryKey;
  return async function slot(deckId, page) {
    const nextKey = deckId == null || page == null ? null : `${deckId}:${page}`;
    if (key === nextKey) return;
    key = nextKey;
    if (retryKey !== nextKey) { retryKey = nextKey; retries = 0; }
    const request = ++generation;
    if (nextKey === null || displayedDeck !== deckId) {
      image.hidden = true;
      image.removeAttribute('src');
      if (url) URL.revokeObjectURL(url);
      url = null;
      displayedDeck = undefined;
    }
    if (nextKey === null) return;
    // One render at a time; pages skipped past while it runs are never rendered, so fast stepping can't queue a backlog.
    while (inflight) { await inflight; if (request !== generation) return; }
    let done, pendingUrl;
    inflight = new Promise(resolve => { done = resolve; });
    try {
      const bytes = await call('render_slide', maxSide ? { deckId, page, maxSide } : { deckId, page });
      if (request !== generation) return;
      pendingUrl = URL.createObjectURL(new Blob([Array.isArray(bytes) ? Uint8Array.from(bytes) : bytes], { type: 'image/png' }));
      const pendingImage = new Image();
      pendingImage.src = pendingUrl;
      await pendingImage.decode();
      if (request !== generation) return;
      image.src = pendingUrl;
      image.hidden = false;
      if (url) URL.revokeObjectURL(url);
      url = pendingUrl;
      displayedDeck = deckId;
      pendingUrl = null;
    } catch (error) {
      if (request === generation) {
        key = undefined;
        image.hidden = true;
        image.removeAttribute('src');
        if (url) URL.revokeObjectURL(url);
        url = null;
        displayedDeck = undefined;
        onError(error);
        // Retry a transient render failure; navigation bumps generation and cancels it.
        if (retries++ < 2) setTimeout(() => { if (request === generation) void slot(deckId, page); }, 1000);
      }
    } finally {
      if (pendingUrl) URL.revokeObjectURL(pendingUrl);
      inflight = null;
      done();
    }
  };
}
export function createRefresh(fetchState, render) {
  let running = false, queued = false;
  return async () => {
    if (running) { queued = true; return; }
    running = true;
    do {
      queued = false;
      try { await render(await fetchState()); } catch (error) { console.error(error); }
    } while (queued);
    running = false;
  };
}
