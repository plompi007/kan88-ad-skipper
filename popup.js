const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

const REASONS = {
  manual: 'לחצת על הכפתור',
  keyword: 'מילת פרסומת בשידור',
  'no-song': 'אין שיר מזוהה',
  'stale-song': 'אותו שיר יותר מדי זמן',
  sound: 'זיהיתי פרסומת או ג\'ינגל מוכרים',
};

async function render() {
  const { state: s, settings, audio } = await send({ type: 'get-status' });
  $('enabled').checked = settings.enabled;
  const toLearn = Math.max(0, (settings.learnBreaks ?? 3) - (audio?.learnedBreaks || 0));
  if (s.mode === 'break' && s.learnOnly) {
    const secs = Math.round((Date.now() - s.breakStart) / 1000);
    $('mode').textContent = `🔴 מסמן הפסקה (${secs} שנ')`;
    $('radio').textContent = 'הרדיו ממשיך להתנגן. לחץ שוב כשהשיר חוזר.';
    $('toggle').textContent = 'השיר חזר: סיום סימון';
  } else if (s.mode === 'break') {
    const secs = Math.round((Date.now() - s.breakStart) / 1000);
    $('mode').textContent = `🎵 ספוטיפיי מנגן (${secs} שנ')`;
    $('radio').textContent =
      s.breakReason === 'sound'
        ? `סיבה: ${REASONS.sound}. חוזר לרדיו כשההפסקה נגמרת (הפסקה רגילה: כ-${audio?.typicalSec || 150} שנ').`
        : `סיבה: ${REASONS[s.breakReason] || s.breakReason}. לחץ שוב כשהפרסומות נגמרות, כדי שאלמד אותן.`;
    $('toggle').textContent = 'חזרה לרדיו';
  } else {
    $('mode').textContent = s.kanTabId == null ? 'לא מצאתי לשונית של כאן 88' : s.kanPlaying ? '📻 הרדיו מנגן' : 'הרדיו פתוח אבל לא מנגן';
    $('radio').textContent = s.program ? `תוכנית: ${s.program}` : '';
    $('toggle').textContent = toLearn ? 'הפסקה התחילה: סמן' : 'פרסומת עכשיו ← ספוטיפיי';
  }
  $('song').textContent = s.song ? `עכשיו: ${s.song}` : s.kanTabId != null ? 'עכשיו: אין שיר מזוהה' : '';
  $('error').textContent = s.lastError || (!settings.playlistUrl ? 'צריך להגדיר פלייליסט בהגדרות.' : '');
  $('prepare').hidden = settings.driver !== 'tab';

  const hearing = audio?.listening && audio.status === 'ok';
  $('ears').textContent = s.kanTabId == null || !s.kanPlaying
    ? ''
    : hearing
      ? '👂 שומע את הרדיו'
      : audio?.status === 'silent'
        ? 'לא מצליח לשמוע את הרדיו מתוך העמוד'
        : 'מתחיל להאזין לרדיו…';
  const mins = Math.floor((audio?.learnedSec || 0) / 60);
  const secs = (audio?.learnedSec || 0) % 60;
  $('learned').textContent =
    (audio?.learnedSec ? `למדתי ${mins ? `${mins} דק' ו-` : ''}${secs} שנ' של פרסומות. ` : '') +
    (toLearn
      ? `עוד ${toLearn} הפסקות לסמן: לחץ כשהפרסומות מתחילות וכשהשיר חוזר. בינתיים הרדיו לא מושתק.`
      : 'מעביר לספוטיפיי לבד כשאני מזהה הפסקה.');
  $('captureRow').hidden = !(s.kanPlaying && !s.tabCapture && audio?.status === 'silent');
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
$('capture').addEventListener('click', async () => {
  const { state: s } = await send({ type: 'get-status' });
  $('captureMsg').textContent = '';
  try {
    const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: s.kanTabId });
    const r = await send({ type: 'tab-capture-start', streamId });
    $('captureMsg').textContent = r?.ok ? 'עכשיו אני מאזין ללשונית ✓' : r?.error || 'לא הצליח';
  } catch {
    $('captureMsg').textContent = 'עבור ללשונית של כאן 88, לחץ שם על הסמל של התוסף ואז על הכפתור הזה.';
  }
});

chrome.commands.getAll().then((cmds) => {
  const c = cmds.find((x) => x.name === 'toggle-break');
  if (c?.shortcut) $('shortcut').textContent = c.shortcut;
});

render();
setInterval(render, 1000);
