const $ = id => document.getElementById(id);

export function setText(id, text) {
  const node = $(id);
  if (node.textContent !== text) node.textContent = text;
}

export function fmt(seconds) {
  const n = Math.abs(seconds);
  return `${seconds < 0 ? '−' : ''}${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
}

export function renderStatus(s, audienceImage) {
  const mode = s.blank ? 'black' : s.frozen ? 'frozen' : s.page ? 'live' : 'noslide';
  const visibility = s.audience_visible === true ? 'visible' : s.audience_visible === false ? 'hidden' : 'unknown';
  const visible = visibility === 'visible';
  const publicPage = visible && !s.blank ? s.audience_page : null;
  const display = [s.audience_fullscreen == null ? '' : s.audience_fullscreen ? 'Fullscreen' : 'Windowed', s.audience_display].filter(Boolean).join(' · ');
  const modeText = { live: 'Live', frozen: 'Frozen', black: 'Black', noslide: 'No slide' }[mode];
  const windowText = { visible: 'Window shown', hidden: 'Window hidden', unknown: 'Window status unavailable' }[visibility];
  for (const id of ['audience-summary', 'audience-trigger']) Object.assign($(id).dataset, { mode, visibility });
  setText('output', modeText);
  setText('audience-window-status', windowText);
  setText('audience-compact', `${modeText} · ${visibility === 'hidden' ? 'Hidden' : visible ? (publicPage ? `Slide ${publicPage}` : 'Window shown') : 'Window status unknown'}`);
  $('audience-placeholder').hidden = publicPage != null || (visible && s.blank);
  setText('audience-placeholder', visible ? 'No slide' : windowText);
  void audienceImage(s.deck_id, publicPage);
  setText('audience-headline', visibility === 'hidden' ? 'Audience window is hidden' : !visible ? windowText : s.blank ? 'Black screen · slide hidden' : publicPage == null ? 'No slide on screen' : s.frozen ? `Slide ${publicPage} held · you are on ${s.page}` : `Slide ${publicPage} · same as you`);
  const detail = visibility === 'hidden' ? 'Show the audience window to go public.' : !visible ? '' : s.blank ? 'Navigate privately. Turn off Black screen to reveal.' : s.frozen ? 'Navigate privately. Turn off Freeze slide to go live.' : s.page ? 'Audience follows your navigation.' : 'Open a PDF to start presenting.';
  setText('audience-detail', [detail, visible && display].filter(Boolean).join(' '));
  setText('audience-toggle-label', visible ? 'Hide audience' : visibility === 'hidden' ? 'Show audience' : 'Show / hide audience');
  setText('audience-fullscreen-label', s.audience_fullscreen ? 'Exit fullscreen' : 'Fullscreen');
  $('audience-fullscreen').disabled = visibility === 'hidden';
  $('audience-swap').disabled = s.display_count != null && s.display_count < 2;
  $('audience-swap').title = $('audience-swap').disabled ? 'Requires two displays' : '';
  $('blank').disabled = !s.page && !s.blank;
  $('freeze').disabled = !s.page;
  for (const [id, on] of [['blank', s.blank], ['freeze', s.frozen]]) {
    $(id).setAttribute('aria-pressed', on);
    setText(`${id}-state`, on ? 'On' : 'Off');
  }
  setText('current-cue', !s.page ? '' : !visible ? windowText : s.blank ? 'Audience sees black' : s.frozen ? `Audience holds slide ${publicPage ?? '—'}` : publicPage === s.page ? 'Audience sees this slide' : 'Audience follows the current slide');
  $('current-cue').dataset.mode = visible ? mode : 'noslide';

  const position = $('slide-progress');
  position.max = s.page_count || 1;
  position.value = s.page || 0;
  setText('position-detail', !s.page ? 'Open a PDF to begin' : !s.next_page ? 'Last slide · end of deck' : s.page === 1 ? 'First slide · next is slide 2' : `Next is slide ${s.next_page}`);

  const timer = s.time_status === 'over' ? 'over' : s.time_status === 'low' ? 'low' : s.timer_running ? 'running' : s.timer_paused ? 'paused' : 'stopped';
  const timerText = { over: 'Over time', low: 'One minute or less', running: 'Running', paused: 'Paused', stopped: 'Stopped' }[timer];
  for (const id of ['time-summary', 'timer-trigger', 'status']) $(id).dataset.state = timer;
  const remaining = fmt(s.remaining_seconds);
  setText('time-left', remaining);
  setText('time-state', timerText);
  setText('timer-compact', `${remaining} · ${timerText}${(timer === 'low' || timer === 'over') && s.timer_paused ? ' · Paused' : ''}`);
  const progress = $('time-progress');
  progress.max = s.target_seconds;
  progress.value = Math.min(s.elapsed_seconds, s.target_seconds);
  setText('time-detail', timer === 'over' ? `Over time by ${fmt(-s.remaining_seconds)}${s.timer_paused ? ' · Paused' : ''}` : timer === 'low' ? (s.timer_paused ? 'Paused · Resume when ready' : 'Start wrapping up') : timer === 'paused' ? 'Press Resume to continue' : timer === 'stopped' ? `Target ${s.target_seconds / 60} min · Starts on the first forward move` : `Elapsed ${fmt(s.elapsed_seconds)} of ${s.target_seconds / 60} min`);
  setText('elapsed', fmt(s.elapsed_seconds));
  setText('remaining', remaining);
  setText('slide-time', fmt(s.slide_seconds));
  setText('status', `${timer === 'low' || timer === 'over' ? timerText : `Timer ${timerText.toLowerCase()}`}${(timer === 'low' || timer === 'over') && s.timer_paused ? ' · Paused' : ''}`);
  setText('pause', s.timer_running ? 'Pause timer' : s.timer_paused ? 'Resume timer' : 'Start timer');
}
