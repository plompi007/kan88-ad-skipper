// הלב של התוסף: מחליט מתי יש הפסקת פרסומות, משתיק את לשונית כאן 88
// ומפעיל את ספוטיפיי, ובסוף ההפסקה מחזיר את הרדיו.
import { DEFAULTS, getSettings } from './settings.js';
import * as spotifyApi from './spotify-api.js';
import * as spotifyTab from './spotify-tab.js';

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
  lastError: '',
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

// ---------- הפסקה: התחלה וסיום ----------
let busy = false;

async function startBreak(reason) {
  if (busy) return;
  busy = true;
  try {
    const settings = await getSettings();
    const s = await getState();
    if (s.mode === 'break') return;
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
    if (s.kanTabId != null) {
      await chrome.tabs.update(s.kanTabId, { muted: true }).catch(() => {});
    }
    await setState({
      mode: 'break',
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

async function endBreak(reason) {
  if (busy) return;
  busy = true;
  try {
    const settings = await getSettings();
    const s = await getState();
    if (s.mode !== 'break') return;
    if (s.kanTabId != null) {
      await chrome.tabs.update(s.kanTabId, { muted: false }).catch(() => {});
    }
    const res = await driverFor(settings).pause(settings);
    const secs = Math.round((Date.now() - s.breakStart) / 1000);
    await setState({
      mode: 'radio',
      breakStart: 0,
      breakReason: '',
      cooldownUntil: Date.now() + settings.cooldownSec * 1000,
      lastError: res.ok ? '' : res.error || '',
    });
    await log('break-end', { reason, seconds: secs, song: s.song, note: res.ok ? res.note : res.error });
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
    if (elapsed >= settings.maxBreakSec) return endBreak('max-time');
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
        if (s.mode === 'break' && !msg.playing) {
          await setState({
            lastError: 'הדפדפן לא נתן לספוטיפיי להתחיל לבד. היכנס ללשונית של ספוטיפיי ולחץ שם פעם אחת על נגן.',
          });
          await log('spotify-blocked', {});
        }
        return {};
      }
      case 'get-status': {
        const [s, settings] = await Promise.all([getState(), getSettings()]);
        return { state: s, settings, connected: await spotifyApi.isConnected() };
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
        await setState({ lastError: '' });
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
    await startBreak('manual');
  }
  return { state: await getState() };
}

chrome.commands.onCommand.addListener((cmd) => {
  if (cmd === 'toggle-break') toggleBreak();
});

// לשונית הרדיו נסגרה או ניווטה הלאה
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const s = await getState();
  if (tabId === s.kanTabId) {
    if (s.mode === 'break') await endBreak('radio-closed');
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
