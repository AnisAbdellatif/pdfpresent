import { call, subscribe, createImageSlot, createRefresh } from './bridge.js';
const slide = createImageSlot(document.getElementById('slide'));
const refresh = createRefresh(() => call('get_state'), (state) => { void slide(state.blank ? null : state.deck_id, state.page); });
subscribe(refresh).catch(console.error).then(refresh);
