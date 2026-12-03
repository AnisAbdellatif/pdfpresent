// Update channel switch and manual check in the settings dialog; Rust owns the feeds and installs.
export function initUpdates(call, root, { subscribe, confirmUnsaved }) {
  const buttons = [...root.querySelectorAll('#update-settings [data-channel]')];
  const check = root.getElementById('update-check'), status = root.getElementById('update-status');
  const show = (text) => { status.textContent = text; };
  const mark = (channel) => buttons.forEach(b => b.setAttribute('aria-pressed', String(b.dataset.channel === channel)));
  call('get_update_channel').then(mark, console.error);
  for (const button of buttons) {
    button.onclick = async () => {
      try {
        const reason = await call('set_update_channel', { channel: button.dataset.channel });
        mark(button.dataset.channel);
        show(reason ?? `Updates now follow the ${button.dataset.channel} channel.`);
      } catch (error) { show(String(error)); }
    };
  }
  check.onclick = async () => {
    check.disabled = true;
    show('Checking…');
    try {
      const text = await call('check_for_updates');
      if (status.textContent === 'Checking…') show(text); // the install flow may have reported already
    } catch (error) { show(`Update check failed: ${error}`); } finally { check.disabled = false; }
  };
  // Rust asks before restarting so unsaved notes and project changes are never lost silently.
  subscribe(async () => {
    try {
      if (!await confirmUnsaved()) return show('Update postponed: unsaved changes.');
      show('Installing…');
      await call('install_update');
    } catch (error) { show(`Update failed: ${error}`); }
  }, 'update-install-requested').catch((error) => show(String(error)));
}
