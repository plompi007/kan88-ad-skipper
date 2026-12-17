// מצב "לשונית ספוטיפיי": שולט בנגן של open.spotify.com שפתוח בכרום.
// לא דורש הגדרה מיוחדת, רק להיות מחובר לספוטיפיי בדפדפן.
import { webPath } from './settings.js';

async function findTab() {
  const { spotifyTabId } = await chrome.storage.session.get('spotifyTabId');
  if (spotifyTabId != null) {
    try {
      const t = await chrome.tabs.get(spotifyTabId);
      if (t?.url?.startsWith('https://open.spotify.com/')) return t;
    } catch {
      /* הלשונית נסגרה */
    }
  }
  const tabs = await chrome.tabs.query({ url: 'https://open.spotify.com/*' });
  if (tabs.length) {
    await chrome.storage.session.set({ spotifyTabId: tabs[0].id });
    return tabs[0];
  }
  return null;
}

function waitForLoad(tabId, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const done = () => {
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve();
    };
    const listener = (id, info) => {
      if (id === tabId && info.status === 'complete') done();
    };
    const timer = setTimeout(done, timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function send(tabId, msg) {
  try {
    return await chrome.tabs.sendMessage(tabId, msg);
  } catch {
    // הסקריפט עוד לא נטען בלשונית (למשל לשונית שנפתחה לפני התקנת התוסף)
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content-spotify.js'] }).catch(() => {});
    await sleep(500);
    try {
      return await chrome.tabs.sendMessage(tabId, msg);
    } catch (e) {
      return { ok: false, note: String(e?.message || e) };
    }
  }
}

export async function play(settings) {
  const path = webPath(settings.playlistUrl);
  if (!path) return { ok: false, error: 'קישור הפלייליסט לא תקין.' };
  let tab = await findTab();
  let fresh = false;
  if (!tab) {
    tab = await chrome.tabs.create({ url: `https://open.spotify.com${path}`, active: false, pinned: true });
    await chrome.storage.session.set({ spotifyTabId: tab.id });
    await waitForLoad(tab.id);
    await sleep(3500); // הנגן של ספוטיפיי נטען אחרי שהעמוד עצמו מוכן
    fresh = true;
  }
  let res = await send(tab.id, { type: 'spotify-play', playlistPath: path });
  if (!res?.ok && !fresh) {
    // אין כפתור בעמוד הנוכחי: עוברים לעמוד הפלייליסט ומנסים שוב
    await chrome.tabs.update(tab.id, { url: `https://open.spotify.com${path}` });
    await waitForLoad(tab.id);
    await sleep(3500);
    res = await send(tab.id, { type: 'spotify-play', playlistPath: path });
  }
  if (!res?.ok) {
    return { ok: false, error: 'לא מצאתי את כפתור הניגון בלשונית של ספוטיפיי. ודא שאתה מחובר לספוטיפיי בדפדפן.' };
  }
  return { ok: true, note: `tab:${res.note}` };
}

export async function pause() {
  const tab = await findTab();
  if (!tab) return { ok: true, note: 'no-tab' };
  const res = await send(tab.id, { type: 'spotify-pause' });
  return res?.ok ? { ok: true, note: `tab:${res.note}` } : { ok: false, error: 'לא הצלחתי לעצור את ספוטיפיי בלשונית.' };
}

// האם ספוטיפיי באמת מנגן בלשונית
export async function isPlaying() {
  const tab = await findTab();
  if (!tab) return { known: true, playing: false };
  const res = await send(tab.id, { type: 'spotify-status' });
  if (typeof res?.playing !== 'boolean') return { known: false, playing: false };
  return { known: true, playing: res.playing };
}

export async function forgetTab(tabId) {
  const { spotifyTabId } = await chrome.storage.session.get('spotifyTabId');
  if (spotifyTabId === tabId) await chrome.storage.session.remove('spotifyTabId');
}

// פותח את לשונית ספוטיפיי מראש, כדי שהמשתמש ילחץ בה פעם אחת על נגן
export async function prepare(settings) {
  const path = webPath(settings.playlistUrl);
  if (!path) return { ok: false, error: 'קישור הפלייליסט לא תקין.' };
  let tab = await findTab();
  if (!tab) {
    tab = await chrome.tabs.create({ url: `https://open.spotify.com${path}`, active: true, pinned: true });
    await chrome.storage.session.set({ spotifyTabId: tab.id });
  } else {
    await chrome.tabs.update(tab.id, { active: true });
  }
  return { ok: true };
}
