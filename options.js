import { DEFAULTS, getSettings, saveSettings, parseSpotifyUrl } from './settings.js';

const $ = (id) => document.getElementById(id);
const send = (msg) => chrome.runtime.sendMessage(msg);

const TEXT = ['playlistUrl', 'clientId', 'deviceName', 'keywords'];
const NUM = ['noSongDelaySec', 'staleSongMin', 'minBreakSec', 'maxBreakSec', 'cooldownSec', 'soundConsecutive', 'soundThreshold', 'soundReturnSec', 'learnBreaks'];
const BOOL = ['shuffle', 'only88', 'detectSound', 'detectNoSong', 'detectKeywords', 'detectStaleSong', 'returnOnNewSong', 'autoLearn'];

function driver() {
  return document.querySelector('input[name=driver]:checked')?.value || 'tab';
}

function showDriver() {
  $('apiBox').style.display = driver() === 'api' ? '' : 'none';
  $('prepare').parentElement.style.display = driver() === 'tab' ? '' : 'none';
}

function checkPlaylist() {
  const v = $('playlistUrl').value.trim();
  const p = parseSpotifyUrl(v);
  $('playlistCheck').textContent = !v ? '' : p ? `זוהה: ${p.type} ${p.id}` : 'זה לא נראה כמו קישור של ספוטיפיי';
  $('playlistCheck').className = p || !v ? 'muted' : 'error';
}

async function load() {
  const s = await getSettings();
  for (const k of TEXT) $(k).value = s[k] ?? '';
  for (const k of NUM) $(k).value = s[k];
  for (const k of BOOL) $(k).checked = Boolean(s[k]);
  document.querySelector(`input[name=driver][value=${s.driver}]`).checked = true;
  showDriver();
  checkPlaylist();
  const { uri } = await send({ type: 'redirect-uri' });
  $('redirect').textContent = uri;
  await refreshConn();
}

async function refreshConn() {
  const { connected, audio } = await send({ type: 'get-status' });
  const l = audio?.learnedSec || 0;
  $('learnedInfo').textContent = l ? `למדתי ${Math.floor(l / 60)} דק' ו-${l % 60} שנ' של פרסומות.` : 'עוד לא למדתי פרסומות.';
  $('connState').textContent = connected ? 'מחובר ✓' : 'לא מחובר';
  $('connState').className = connected ? 'ok' : 'muted';
}

async function save() {
  const patch = { driver: driver() };
  for (const k of TEXT) patch[k] = $(k).value.trim();
  for (const k of NUM) {
    const n = Number($(k).value);
    patch[k] = Number.isFinite(n) && $(k).value !== '' ? n : DEFAULTS[k];
  }
  for (const k of BOOL) patch[k] = $(k).checked;
  if (patch.minBreakSec > patch.maxBreakSec) patch.minBreakSec = patch.maxBreakSec;
  await saveSettings(patch);
  $('saved').textContent = 'נשמר ✓';
  setTimeout(() => ($('saved').textContent = ''), 2000);
}

const LABELS = {
  song: 'שיר',
  'radio-play': 'הרדיו התחיל',
  'radio-pause': 'הרדיו נעצר',
  'break-start': '→ ספוטיפיי',
  'break-end': '← רדיו',
  'spotify-error': 'שגיאת ספוטיפיי',
  'spotify-blocked': 'כרום חסם ניגון',
  'spotify-not-playing': 'ספוטיפיי לא מנגן, חזרתי לרדיו',
  'library-cleaned': 'ניקיתי את מה שנלמד לבד',
  error: 'שגיאה',
  learned: 'למדתי',
  unlearned: 'מחקתי מהלמידה',
  'false-alarm': 'קפיצה בטעות',
  'forgot-all': 'שכחתי הכול',
  'audio-ok': 'שומע את הרדיו',
  'audio-silent': 'לא שומע את הרדיו',
  'audio-error': 'בעיה בהאזנה',
  'tab-capture-on': 'מאזין ללשונית',
  'tab-capture-off': 'הפסקתי להאזין ללשונית',
  'tab-capture-error': 'בעיה בהאזנה ללשונית',
};

function fmt(e) {
  const t = new Date(e.t).toLocaleTimeString('he-IL');
  const parts = [t, LABELS[e.type] || e.type];
  if (e.reason) parts.push(`(${e.reason})`);
  if (e.type === 'song') parts.push(e.song ? `"${e.song}"` : '[אין שיר]');
  if (e.seconds != null) parts.push(`${e.seconds} שנ'`);
  if (e.note) parts.push(`· ${e.note}`);
  if (e.source && e.type === 'song') parts.push(`· ${e.source}`);
  if (e.total != null) parts.push(`· סה"כ ${e.total} שנ'`);
  return parts.join(' ');
}

async function loadLog() {
  const { log = [] } = await send({ type: 'get-log' });
  $('log').textContent = log.slice().reverse().map(fmt).join('\n') || 'עוד אין אירועים.';
  return log;
}

for (const r of document.querySelectorAll('input[name=driver]')) r.addEventListener('change', showDriver);
$('playlistUrl').addEventListener('input', checkPlaylist);
$('save').addEventListener('click', save);

$('connect').addEventListener('click', async () => {
  await save();
  $('connState').textContent = 'מתחבר…';
  const r = await send({ type: 'spotify-connect' });
  if (!r?.ok) {
    $('connState').textContent = r?.error || 'החיבור נכשל';
    $('connState').className = 'error';
  } else {
    await refreshConn();
  }
});
$('disconnect').addEventListener('click', async () => {
  await send({ type: 'spotify-disconnect' });
  refreshConn();
});
$('devices').addEventListener('click', async () => {
  const r = await send({ type: 'spotify-devices' });
  $('deviceList').textContent = !r?.ok
    ? r?.error
    : r.devices.length
      ? r.devices.map((d) => `${d.name} (${d.type})${d.active ? ' · פעיל' : ''}`).join(' | ')
      : 'אין מכשירים פתוחים. פתח את ספוטיפיי במחשב.';
});
$('prepare').addEventListener('click', async () => {
  await save();
  const r = await send({ type: 'spotify-prepare' });
  if (r && !r.ok) $('testResult').textContent = r.error;
});
for (const [id, action] of [['testPlay', 'play'], ['testPause', 'pause']]) {
  $(id).addEventListener('click', async () => {
    await save();
    $('testResult').textContent = '…';
    const r = await send({ type: 'spotify-test', action });
    $('testResult').textContent = r?.ok ? 'עבד ✓' : r?.error || 'לא עבד';
    $('testResult').className = r?.ok ? 'ok' : 'error';
  });
}
$('copyLog').addEventListener('click', async () => {
  const log = await loadLog();
  await navigator.clipboard.writeText(log.map(fmt).join('\n'));
  $('logMsg').textContent = 'הועתק ✓';
  setTimeout(() => ($('logMsg').textContent = ''), 2000);
});
$('forget').addEventListener('click', async () => {
  if (!confirm('למחוק את כל הפרסומות שלמדתי?')) return;
  await send({ type: 'forget-sounds' });
  refreshConn();
});
$('clearLog').addEventListener('click', async () => {
  await send({ type: 'clear-log' });
  loadLog();
});

load();
loadLog();
setInterval(loadLog, 3000);
