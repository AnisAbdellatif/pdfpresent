const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
export const call = (command, args) => invoke(command, args);
export const subscribe = (handler) => listen('presentation-changed', handler);
export function createImageSlot(image, onError = console.error) {
  let generation = 0, url = null, key = null;
  return async (deckId, page) => {
    const nextKey = deckId == null || page == null ? null : `${deckId}:${page}`;
    if (generation && key === nextKey) return;
    key = nextKey;
    const request = ++generation;
    if (url) URL.revokeObjectURL(url);
    url = null;
    image.removeAttribute('src');
    image.hidden = true;
    if (deckId == null || page == null) return;
    try {
      const bytes = await call('render_slide', { deckId, page });
      if (request !== generation) return;
      url = URL.createObjectURL(new Blob([Array.isArray(bytes) ? Uint8Array.from(bytes) : bytes], { type: 'image/png' }));
      image.src = url;
      image.hidden = false;
    } catch (error) {
      if (request === generation) { key = null; onError(error); }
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
