export const DEFAULTS = {
  enabled: true,
  // ספוטיפיי
  playlistUrl: 'https://open.spotify.com/playlist/4aS0NScs5WPLEsuDZwnJ3g',
  driver: 'tab', // tab = לשונית ספוטיפיי בדפדפן, api = חיבור לחשבון (עובד גם עם האפליקציה במחשב)
  clientId: '',
  deviceName: '',
  shuffle: true,
  // זיהוי
  only88: true,
  detectKeywords: true,
  keywords: 'פרסומת, פרסומות, תשדיר, חסות, פרומו, advert, commercial',
  detectSound: true, // זיהוי לפי הצליל: פרסומות וג'ינגלים שכבר נלמדו
  soundThreshold: 0.25, // כמה שונה מותר להיות (0 = זהה לגמרי, 0.5 = לא קשור)
  soundConsecutive: 2, // כמה שניות ברצף של התאמה לפני שעוברים לספוטיפיי
  soundReturnSec: 20, // כמה שניות בלי פרסומת מוכרת לפני חזרה לרדיו
  autoLearn: false, // ללמוד לבד פרסומות חדשות בין פרסומות מוכרות (כבוי: הוא למד גם שירים)
  learnBreaks: 3, // כמה הפסקות מסמנים בהתחלה בלי להשתיק את הרדיו (כדי לשמוע מתי השיר חוזר)
  detectNoSong: false,
  noSongDelaySec: 20,
  detectStaleSong: false,
  staleSongMin: 8,
  // חזרה לרדיו
  returnOnNewSong: true,
  minBreakSec: 30,
  maxBreakSec: 240,
  cooldownSec: 60,
};

export async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  const merged = { ...DEFAULTS, ...(settings || {}) };
  if (!merged.playlistUrl) merged.playlistUrl = DEFAULTS.playlistUrl;
  return merged;
}

export async function saveSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  await chrome.storage.local.set({ settings: next });
  return next;
}

// https://open.spotify.com/intl-he/playlist/ID?si=... או spotify:playlist:ID
export function parseSpotifyUrl(input) {
  const text = (input || '').trim();
  let m = text.match(/^spotify:(playlist|album|artist|show):([A-Za-z0-9]+)/);
  if (m) return { type: m[1], id: m[2] };
  m = text.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(?:user\/[^/]+\/)?(playlist|album|artist|show)\/([A-Za-z0-9]+)/);
  if (m) return { type: m[1], id: m[2] };
  return null;
}

export function contextUri(input) {
  const p = parseSpotifyUrl(input);
  return p ? `spotify:${p.type}:${p.id}` : null;
}

export function webPath(input) {
  const p = parseSpotifyUrl(input);
  return p ? `/${p.type}/${p.id}` : null;
}
