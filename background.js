// הלב של התוסף: מחליט מתי יש הפסקת פרסומות, משתיק את לשונית כאן 88
// ומפעיל את ספוטיפיי, ובסוף ההפסקה מחזיר את הרדיו.
import { DEFAULTS, getSettings } from './settings.js';
import * as spotifyApi from './spotify-api.js';
import * as spotifyTab from './spotify-tab.js';
import * as audioLearn from './audio-learn.js';

// ---------- יומן אירועים (לכיוונון הזיהוי) ----------
const LOG_MAX = 400;
let logQueue = Promise.resolve();
function log(type, data = {}) {
  const entry = { t: Date.now(), type, ...data };
  logQueue = logQueue.then(async () => {
    const { log: arr = [] } = await chrome.storage.local.get('log');
    arr.push(entry);
    while (arr.length > LOG_MAX) arr.shift();
    await chrome.storage.local.set({ log: arr });
  });
  return logQueue;
}

// ---------- מצב ----------
const EMPTY_STATE = {
  mode: 'radio', // radio | break
  kanTabId: null,
  kanPlaying: false,
  kan88: false,
  song: '',
  program: '',
  songSource: '',
  lastNonEmptySong: '',
  songSince: 0,
  emptySince: 0,
  breakStart: 0,
  breakReason: '',
  songAtBreak: '',
  cooldownUntil: 0,
  spotifyFailAt: 0,
  lastError: '',
  tabCapture: false, // מאזינים לשמע דרך הלשונית כולה (אחרי אישור בלחיצה)
  learnOnly: false, // הפסקה מסומנת ללמידה: הרדיו ממשיך להתנגן וספוטיפיי לא מופעל
};

async function getState() {
  const { state } = await chrome.storage.session.get('state');
  return { ...EMPTY_STATE, ...(state || {}) };
}
async function setState(patch) {
  const s = { ...(await getState()), ...patch };
  await chrome.storage.session.set({ state: s });
  await updateBadge(s);
  return s;
}

async function updateBadge(s) {
  const settings = await getSettings();
  let text = '';
  let color = '#7c3aed';
  if (!settings.enabled) {
    text = 'OFF';
    color = '#6b7280';
  } else if (s.lastError) {
    text = '!';
    color = '#dc2626';
  } else if (s.mode === 'break' && s.learnOnly) {
    text = 'REC';
    color = '#f59e0b';
  } else if (s.mode === 'break') {
    text = '♪';
    color = '#1db954';
  }
  await chrome.action.setBadgeText({ text });
  await chrome.action.setBadgeBackgroundColor({ color });
}

function driverFor(settings) {
  return settings.driver === 'api' ? spotifyApi : spotifyTab;
}

function keywordRegex(settings) {
  const words = (settings.keywords || '')
    .split(',')
    .map((w) => w.trim())
    .filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return words.length ? new RegExp(words.join('|'), 'i') : null;
}

// ---------- השתקת הרדיו ----------
async function sendOffscreen(type, data = {}) {
  try {
    return await chrome.runtime.sendMessage({ target: 'offscreen', type, ...data });
  } catch (e) {
    return { ok: false, error: String(e?.message || e) };
  }
}

async function setRadioMuted(s, muted) {
  if (s.tabCapture) {
    await sendOffscreen('offscreen-mute', { muted });
  } else if (s.kanTabId != null) {
    await chrome.tabs.update(s.kanTabId, { muted }).catch(() => {});
  }
}

// ---------- הפסקה: התחלה וסיום ----------
let busy = false;
// בדיקה שספוטיפיי באמת מנגן, כדי שלא יישאר שקט
const SPOTIFY_FIRST_CHECK_SEC = 4;
const SPOTIFY_CHECK_EVERY_SEC = 5;
const SPOTIFY_FAIL_PAUSE_MIN = 10; // אחרי שספוטיפיי לא ניגן, לא עוברים לבד בזמן הזה
let spotifyCheck = { at: 0, misses: 0, running: false };
const NOT_PLAYING_ERROR =
  'ספוטיפיי לא התחיל לנגן, אז החזרתי את הרדיו. היכנס ללשונית של ספוטיפיי ולחץ שם פעם אחת על נגן ואז על עצור.';

async function startBreak(reason) {
  if (busy) return;
  busy = true;
  try {
    const settings = await getSettings();
    const s = await getState();
    if (s.mode === 'break') return;
    // בהפסקות הראשונות רק מסמנים: הרדיו ממשיך להתנגן כדי שתשמע מתי השיר חוזר
    const learnOnly = reason === 'manual' && (await audioLearn.learnedBreakCount()) < settings.learnBreaks;
    if (learnOnly) {
      await audioLearn.breakStarted(reason, log);
      await setState({ mode: 'break', learnOnly: true, breakStart: Date.now(), breakReason: reason, songAtBreak: s.song || s.lastNonEmptySong, lastError: '' });
      await log('break-start', { reason, song: s.song, note: 'learn-only' });
      return;
    }
    if (!settings.playlistUrl) {
      await setState({ lastError: 'לא הוגדר פלייליסט. פתח את ההגדרות של התוסף.' });
      await log('error', { note: 'no-playlist' });
      return;
    }
    const res = await driverFor(settings).play(settings);
    if (!res.ok) {
      await setState({ lastError: res.error || 'לא הצלחתי להפעיל את ספוטיפיי' });
      await log('spotify-error', { reason, note: res.error });
      return;
    }
    await setRadioMuted(s, true);
    await audioLearn.breakStarted(reason, log, { autoLearn: settings.autoLearn });
    spotifyCheck = { at: Date.now(), misses: 0, running: false };
    await setState({
      mode: 'break',
      learnOnly: false,
      breakStart: Date.now(),
      breakReason: reason,
      songAtBreak: s.song || s.lastNonEmptySong,
      lastError: '',
    });
    await log('break-start', { reason, song: s.song, program: s.program, note: res.note });
  } finally {
    busy = false;
  }
}

async function endBreak(reason, error = '', spotifyFailed = false) {
  if (busy) return;
  busy = true;
  try {
    const settings = await getSettings();
    const s = await getState();
    if (s.mode !== 'break') return;
    const res = s.learnOnly ? { ok: true, note: 'learn-only' } : await driverFor(settings).pause(settings);
    if (!s.learnOnly) await setRadioMuted(s, false);
    const secs = Math.round((Date.now() - s.breakStart) / 1000);
    await setState({
      mode: 'radio',
      learnOnly: false,
      breakStart: 0,
      breakReason: '',
      cooldownUntil: Date.now() + settings.cooldownSec * 1000,
      lastError: error || (res.ok ? '' : res.error || ''),
      ...(spotifyFailed ? { spotifyFailAt: Date.now() } : {}),
    });
    await log('break-end', { reason, seconds: secs, song: s.song, note: res.ok ? res.note : res.error });
    await audioLearn.breakEnded(reason, log, { autoLearn: settings.autoLearn });
  } finally {
    busy = false;
  }
}

// ---------- ההחלטה ----------
async function evaluate() {
  const settings = await getSettings();
  const s = await getState();
  const now = Date.now();

  if (s.mode === 'break') {
    const elapsed = (now - s.breakStart) / 1000;
    if (!settings.enabled) return endBreak('disabled');
    if (s.kanTabId == null) return endBreak('radio-closed');
    if (s.learnOnly) {
      // בסימון מחכים ללחיצה שלך. אם נשכח, מפסיקים אחרי 10 דקות בלי ללמוד כלום
      if (elapsed >= 600) return endBreak('max-time');
      return;
    }
    if (elapsed >= settings.maxBreakSec) return endBreak('max-time');
    // אם ספוטיפיי לא מנגן, אין טעם להשאיר את הרדיו מושתק
    if (
      elapsed >= SPOTIFY_FIRST_CHECK_SEC &&
      !spotifyCheck.running &&
      now - spotifyCheck.at >= SPOTIFY_CHECK_EVERY_SEC * 1000
    ) {
      spotifyCheck.running = true;
      spotifyCheck.at = now;
      try {
        const st = await driverFor(settings).isPlaying();
        if (st.known && !st.playing) spotifyCheck.misses++;
        else if (st.known) spotifyCheck.misses = 0;
      } finally {
        spotifyCheck.running = false;
      }
      if (spotifyCheck.misses >= 2) {
        await log('spotify-not-playing', {});
        return endBreak('spotify-not-playing', NOT_PLAYING_ERROR, true);
      }
    }
    // חוזרים כשכבר כמה שניות לא נשמע צליל מוכר, אבל רק אם הצליל האחרון היה סוף של הפסקה,
    // או שעבר כבר בערך האורך הרגיל של הפסקה. אחרי הקלטת הפתיחה יכולות לבוא פרסומות חדשות.
    if (
      s.breakReason === 'sound' &&
      audioLearn.isHearing() &&
      audioLearn.secondsSinceMatch() >= settings.soundReturnSec &&
      (audioLearn.lastMatchPos() === 'end' || elapsed >= (await audioLearn.typicalBreakSec()))
    ) {
      return endBreak('sound-ended');
    }
    if (
      settings.returnOnNewSong &&
      elapsed >= settings.minBreakSec &&
      s.song &&
      s.song !== s.songAtBreak
    ) {
      return endBreak('new-song');
    }
    return;
  }

  if (!settings.enabled || !s.kanPlaying || s.kanTabId == null) return;
  if (settings.only88 && !s.kan88) return;
  // ספוטיפיי לא ניגן בפעם הקודמת: לא משתיקים שוב את הרדיו עד שתלחץ בעצמך או שיעברו 10 דקות
  if (s.spotifyFailAt && now - s.spotifyFailAt < SPOTIFY_FAIL_PAUSE_MIN * 60000) return;
  // צליל מוכר הוא סימן חזק, אז הוא לא מחכה לסוף זמן ההמתנה אחרי חזרה
  if (
    settings.detectSound &&
    audioLearn.streak() >= settings.soundConsecutive &&
    (await audioLearn.learnedBreakCount()) >= settings.learnBreaks
  ) {
    return startBreak('sound');
  }
  if (now < s.cooldownUntil) return;

  const re = settings.detectKeywords ? keywordRegex(settings) : null;
  if (re && s.song && re.test(s.song)) return startBreak('keyword');

  if (settings.detectNoSong && !s.song && s.emptySince && now - s.emptySince >= settings.noSongDelaySec * 1000) {
    return startBreak('no-song');
  }

  if (settings.detectStaleSong && s.song && s.songSince && now - s.songSince >= settings.staleSongMin * 60000) {
    return startBreak('stale-song');
  }
}

async function onKanState(msg, tabId) {
  const s = await getState();
  // אם יש כבר לשונית רדיו אחרת שמנגנת, מתעלמים מלשוניות כאן אחרות שלא מנגנות
  if (s.kanTabId != null && s.kanTabId !== tabId && s.kanPlaying && !msg.playing) return;
  if (s.mode === 'break' && s.kanTabId != null && s.kanTabId !== tabId) return;

  const now = Date.now();
  const song = msg.song || '';
  const patch = {
    kanTabId: tabId,
    kanPlaying: Boolean(msg.playing),
    kan88: Boolean(msg.kan88),
    song,
    program: msg.program || '',
    songSource: msg.source || '',
  };
  if (song !== s.song) {
    if (song) {
      patch.songSince = now;
      patch.emptySince = 0;
      patch.lastNonEmptySong = song;
    } else {
      patch.emptySince = now;
    }
    await log('song', { song, program: msg.program, source: msg.source, playing: msg.playing, mode: s.mode });
  } else if (!song && !s.emptySince) {
    patch.emptySince = now;
  }
  if (Boolean(msg.playing) !== s.kanPlaying) {
    await log(msg.playing ? 'radio-play' : 'radio-pause', { song });
  }
  await setState(patch);
  await evaluate();
}

// ---------- הודעות ----------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case 'kan-state':
        await onKanState(msg, sender.tab?.id ?? null);
        return {};
      case 'audio-hashes': {
        const s = await getState();
        if (msg.source === 'element' && (s.tabCapture || (s.kanTabId != null && sender.tab?.id !== s.kanTabId))) return {};
        const settings = await getSettings();
        await audioLearn.onHashes({ ...msg, threshold: settings.soundThreshold }, { log, kanPlaying: s.kanPlaying });
        await evaluate();
        return {};
      }
      case 'audio-error':
        await log('audio-error', { note: msg.error });
        return {};
      case 'tab-capture-start':
        return startTabCapture(msg.streamId);
      case 'tab-capture-ended':
        await tabCaptureStopped('ended');
        return {};
      case 'forget-sounds':
        await audioLearn.forget(log);
        return {};
      case 'kan-heartbeat': {
        const s = await getState();
        if (sender.tab?.id === s.kanTabId && Boolean(msg.playing) !== s.kanPlaying) {
          await setState({ kanPlaying: Boolean(msg.playing) });
        }
        await evaluate();
        return {};
      }
      case 'spotify-tab-status': {
        const s = await getState();
        if (s.mode === 'break' && !s.learnOnly && !msg.playing) {
          // הדפדפן לא נתן לספוטיפיי להתחיל לבד: מחזירים מיד את הרדיו במקום להשאיר שקט
          await log('spotify-blocked', {});
          await endBreak('spotify-blocked', NOT_PLAYING_ERROR, true);
        }
        return {};
      }
      case 'get-status': {
        const [s, settings] = await Promise.all([getState(), getSettings()]);
        await audioLearn.ensureLoaded();
        return { state: s, settings, connected: await spotifyApi.isConnected(), audio: audioLearn.info() };
      }
      case 'set-enabled': {
        await chrome.storage.local.set({ settings: { ...(await getSettings()), enabled: Boolean(msg.enabled) } });
        if (!msg.enabled) await endBreak('disabled');
        await updateBadge(await getState());
        return {};
      }
      case 'toggle-break':
        return toggleBreak();
      case 'clear-error':
        await setState({ lastError: '', spotifyFailAt: 0 });
        return {};
      case 'spotify-connect':
        return spotifyApi.connect(await getSettings());
      case 'spotify-disconnect':
        await spotifyApi.disconnect();
        return {};
      case 'spotify-prepare':
        return spotifyTab.prepare(await getSettings());
      case 'spotify-devices':
        return spotifyApi.listDevices();
      case 'spotify-test': {
        const settings = await getSettings();
        const d = driverFor(settings);
        return msg.action === 'play' ? d.play(settings) : d.pause(settings);
      }
      case 'get-log': {
        const { log: arr = [] } = await chrome.storage.local.get('log');
        return { log: arr };
      }
      case 'clear-log':
        await chrome.storage.local.set({ log: [] });
        return {};
      case 'redirect-uri':
        return { uri: chrome.identity.getRedirectURL() };
      default:
        return {};
    }
  })()
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
  return true;
});

async function toggleBreak() {
  const s = await getState();
  if (s.mode === 'break') {
    await endBreak('manual');
  } else {
    await setState({ spotifyFailAt: 0 }); // לחיצה שלך מחזירה את המעבר האוטומטי
    await startBreak('manual');
  }
  return { state: await getState() };
}

// ---------- האזנה דרך הלשונית כולה (כשהאתר לא נותן לשמוע את הנגן ישירות) ----------
async function ensureOffscreen() {
  const ctxs = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (ctxs.length) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA'],
    justification: 'להאזין לשידור של כאן 88 כדי לזהות פרסומות',
  });
}

async function startTabCapture(streamId) {
  const s = await getState();
  if (!streamId) return { ok: false, error: 'no-stream-id' };
  await ensureOffscreen();
  const res = await sendOffscreen('offscreen-start', { streamId, muted: s.mode === 'break' });
  if (!res?.ok) {
    await log('tab-capture-error', { note: res?.error });
    return { ok: false, error: res?.error || 'לא הצלחתי להאזין ללשונית' };
  }
  if (s.kanTabId != null) {
    await chrome.tabs.update(s.kanTabId, { muted: false }).catch(() => {});
    chrome.tabs.sendMessage(s.kanTabId, { type: 'listen-element', on: false }).catch(() => {});
  }
  await setState({ tabCapture: true });
  await log('tab-capture-on', {});
  return { ok: true };
}

async function tabCaptureStopped(why) {
  const s = await getState();
  if (!s.tabCapture) return;
  await sendOffscreen('offscreen-stop');
  await setState({ tabCapture: false });
  if (s.kanTabId != null) {
    if (s.mode === 'break') await chrome.tabs.update(s.kanTabId, { muted: true }).catch(() => {});
    chrome.tabs.sendMessage(s.kanTabId, { type: 'listen-element', on: true }).catch(() => {});
  }
  await log('tab-capture-off', { note: why });
}

chrome.commands.onCommand.addListener(async (cmd, tab) => {
  if (cmd !== 'toggle-break') return;
  const s = await getState();
  // לחיצה על הקיצור בלשונית של כאן היא גם אישור להאזין לה, אם עדיין לא שומעים אותה
  if (!s.tabCapture && tab?.id != null && tab.id === s.kanTabId && audioLearn.info().status !== 'ok') {
    try {
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
      await startTabCapture(streamId);
    } catch (e) {
      await log('tab-capture-error', { note: String(e?.message || e) });
    }
  }
  await toggleBreak();
});

// לשונית הרדיו נסגרה או ניווטה הלאה
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const s = await getState();
  if (tabId === s.kanTabId) {
    if (s.mode === 'break') await endBreak('radio-closed');
    await tabCaptureStopped('tab-closed');
    await setState({ kanTabId: null, kanPlaying: false, song: '', emptySince: 0 });
  }
  await spotifyTab.forgetTab(tabId);
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  const { settings } = await chrome.storage.local.get('settings');
  await chrome.storage.local.set({ settings: { ...DEFAULTS, ...(settings || {}) } });
  await updateBadge(await getState());
  if (reason === 'install') chrome.runtime.openOptionsPage();
});

chrome.runtime.onStartup.addListener(async () => updateBadge(await getState()));
