const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

const REASONS = {
  manual: 'לחצת על הכפתור',
  keyword: 'מילת פרסומת בשידור',
  'no-song': 'אין שיר מזוהה',
  'stale-song': 'אותו שיר יותר מדי זמן',
};

async function render() {
  const { state: s, settings } = await send({ type: 'get-status' });
  $('enabled').checked = settings.enabled;
  if (s.mode === 'break') {
    const secs = Math.round((Date.now() - s.breakStart) / 1000);
    $('mode').textContent = `🎵 ספוטיפיי מנגן (${secs} שנ')`;
    $('radio').textContent = `סיבה: ${REASONS[s.breakReason] || s.breakReason}. חוזר לרדיו אחרי ${settings.maxBreakSec} שנ' לכל היותר.`;
    $('toggle').textContent = 'חזרה לרדיו';
  } else {
    $('mode').textContent = s.kanTabId == null ? 'לא מצאתי לשונית של כאן 88' : s.kanPlaying ? '📻 הרדיו מנגן' : 'הרדיו פתוח אבל לא מנגן';
    $('radio').textContent = s.program ? `תוכנית: ${s.program}` : '';
    $('toggle').textContent = 'פרסומת עכשיו ← ספוטיפיי';
  }
  $('song').textContent = s.song ? `עכשיו: ${s.song}` : s.kanTabId != null ? 'עכשיו: אין שיר מזוהה' : '';
  $('error').textContent = s.lastError || (!settings.playlistUrl ? 'צריך להגדיר פלייליסט בהגדרות.' : '');
  $('prepare').hidden = settings.driver !== 'tab';
}

$('enabled').addEventListener('change', async (e) => {
  await send({ type: 'set-enabled', enabled: e.target.checked });
  render();
});
$('toggle').addEventListener('click', async () => {
  $('toggle').disabled = true;
  await send({ type: 'toggle-break' });
  $('toggle').disabled = false;
  render();
});
$('prepare').addEventListener('click', async () => {
  const r = await send({ type: 'spotify-prepare' });
  if (r && !r.ok) $('error').textContent = r.error;
});
$('options').addEventListener('click', () => chrome.runtime.openOptionsPage());

chrome.commands.getAll().then((cmds) => {
  const c = cmds.find((x) => x.name === 'toggle-break');
  if (c?.shortcut) $('shortcut').textContent = c.shortcut;
});

render();
setInterval(render, 1000);
