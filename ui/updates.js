// Update channel switch and manual check in the settings dialog; Rust owns the feeds and installs.
export function initUpdates(call, root) {
  const buttons = [...root.querySelectorAll('#update-settings [data-channel]')];
  const check = root.getElementById('update-check'), status = root.getElementById('update-status');
  const show = (text) => { status.textContent = text; };
  const mark = (channel) => buttons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.channel === channel)));
  call('get_update_channel').then(mark, console.error);
  for (const button of buttons) {
    button.onclick = async () => {
      try {
        await call('set_update_channel', { channel: button.dataset.channel });
        mark(button.dataset.channel);
        show(`Updates now follow the ${button.dataset.channel} channel.`);
      } catch (error) { show(String(error)); }
    };
  }
  check.onclick = async () => {
    check.disabled = true;
    show('Checking…');
    try { show(await call('check_for_updates')); } catch (error) { show(`Update check failed: ${error}`); } finally { check.disabled = false; }
  };
}
