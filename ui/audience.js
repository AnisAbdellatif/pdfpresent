import { call, subscribe, createImageSlot, createRefresh } from './bridge.js';
const slide = createImageSlot(document.getElementById('slide'));
let pendingToken;
const refresh = createRefresh(async () => {
  const token = pendingToken;
  return { state: await call('get_state'), token };
}, async ({ state, token }) => {
  if (state.blank) {
    await slide(null, null);
    if (pendingToken !== undefined && pendingToken === token) {
      pendingToken = undefined;
      await call('audience_black_ready', { token });
    }
  } else {
    void slide(state.deck_id, state.page);
    if (token !== undefined && token === pendingToken) pendingToken = undefined;
  }
});
subscribe(token => { pendingToken = token.payload; void refresh(); }, 'audience-black-preflight')
  .then(() => subscribe(refresh)).catch(console.error).then(refresh);
