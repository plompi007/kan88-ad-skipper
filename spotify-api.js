// מצב "חיבור לחשבון": שולט בספוטיפיי דרך ה-Web API הרשמי.
// עובד עם כל מכשיר פעיל בחשבון: האפליקציה במחשב, הנגן בדפדפן וכו'.
// דורש Client ID של אפליקציית מפתחים שהמשתמש יוצר בעצמו ב-developer.spotify.com.
import { contextUri } from './settings.js';

const SCOPES = 'user-modify-playback-state user-read-playback-state';
const API = 'https://api.spotify.com/v1';

function b64url(bytes) {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomVerifier() {
  const bytes = crypto.getRandomValues(new Uint8Array(48));
  return b64url(bytes);
}

async function challengeFor(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return b64url(digest);
}

async function saveTokens(json, clientId) {
  const { spotifyAuth = {} } = await chrome.storage.local.get('spotifyAuth');
  const next = {
    clientId,
    accessToken: json.access_token,
    refreshToken: json.refresh_token || spotifyAuth.refreshToken,
    expiresAt: Date.now() + (json.expires_in - 60) * 1000,
  };
  await chrome.storage.local.set({ spotifyAuth: next });
  return next;
}

export async function isConnected() {
  const { spotifyAuth } = await chrome.storage.local.get('spotifyAuth');
  return Boolean(spotifyAuth?.refreshToken);
}

export async function disconnect() {
  await chrome.storage.local.remove('spotifyAuth');
}

export async function connect(settings) {
  const clientId = (settings.clientId || '').trim();
  if (!clientId) return { ok: false, error: 'צריך קודם להדביק Client ID בהגדרות.' };
  const redirectUri = chrome.identity.getRedirectURL();
  const verifier = randomVerifier();
  const state = randomVerifier().slice(0, 16);
  const url = new URL('https://accounts.spotify.com/authorize');
  url.search = new URLSearchParams({
    client_id: clientId,
    response_type: 'code',
    redirect_uri: redirectUri,
    code_challenge_method: 'S256',
    code_challenge: await challengeFor(verifier),
    scope: SCOPES,
    state,
  }).toString();

  let redirected;
  try {
    redirected = await chrome.identity.launchWebAuthFlow({ url: url.toString(), interactive: true });
  } catch (e) {
    return { ok: false, error: `החיבור לספוטיפיי לא הושלם: ${e?.message || e}` };
  }
  const back = new URL(redirected);
  if (back.searchParams.get('state') !== state) return { ok: false, error: 'תשובה לא צפויה מספוטיפיי.' };
  const code = back.searchParams.get('code');
  if (!code) return { ok: false, error: `ספוטיפיי לא אישר: ${back.searchParams.get('error') || 'לא ידוע'}` };

  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: `קבלת הרשאה נכשלה: ${json.error_description || res.status}` };
  await saveTokens(json, clientId);
  return { ok: true };
}

async function accessToken() {
  const { spotifyAuth } = await chrome.storage.local.get('spotifyAuth');
  if (!spotifyAuth?.refreshToken) throw new Error('not-connected');
  if (spotifyAuth.accessToken && Date.now() < spotifyAuth.expiresAt) return spotifyAuth.accessToken;
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: spotifyAuth.refreshToken,
      client_id: spotifyAuth.clientId,
    }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (json.error === 'invalid_grant') await disconnect();
    throw new Error('refresh-failed');
  }
  return (await saveTokens(json, spotifyAuth.clientId)).accessToken;
}

async function api(method, path, body, retry = true) {
  const token = await accessToken();
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && retry) {
    const { spotifyAuth } = await chrome.storage.local.get('spotifyAuth');
    if (spotifyAuth) await chrome.storage.local.set({ spotifyAuth: { ...spotifyAuth, expiresAt: 0 } });
    return api(method, path, body, false);
  }
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, ok: res.ok, json };
}

function apiError(e) {
  const m = String(e?.message || e);
  if (m === 'not-connected') return 'ספוטיפיי לא מחובר. פתח את ההגדרות ולחץ "התחבר לספוטיפיי".';
  if (m === 'refresh-failed') return 'החיבור לספוטיפיי פג. התחבר שוב בהגדרות.';
  return `שגיאה מול ספוטיפיי: ${m}`;
}

export async function listDevices() {
  try {
    const r = await api('GET', '/me/player/devices');
    if (!r.ok) return { ok: false, error: `ספוטיפיי החזיר ${r.status}` };
    return { ok: true, devices: (r.json?.devices || []).map((d) => ({ id: d.id, name: d.name, type: d.type, active: d.is_active })) };
  } catch (e) {
    return { ok: false, error: apiError(e) };
  }
}

function pickDevice(devices, wanted) {
  const usable = devices.filter((d) => !d.is_restricted);
  if (wanted) {
    const w = wanted.toLowerCase();
    const hit = usable.find((d) => d.name.toLowerCase().includes(w));
    if (hit) return hit;
  }
  return usable.find((d) => d.is_active) || usable.find((d) => d.type === 'Computer') || usable[0] || null;
}

export async function play(settings) {
  const uri = contextUri(settings.playlistUrl);
  if (!uri) return { ok: false, error: 'קישור הפלייליסט לא תקין.' };
  try {
    const dev = await api('GET', '/me/player/devices');
    if (!dev.ok) return { ok: false, error: `ספוטיפיי החזיר ${dev.status} ברשימת המכשירים` };
    const device = pickDevice(dev.json?.devices || [], settings.deviceName);
    if (!device) return { ok: false, error: 'לא נמצא מכשיר ספוטיפיי פעיל. פתח את ספוטיפיי במחשב (אפליקציה או דפדפן).' };

    const cur = await api('GET', '/me/player');
    const sameContext = cur.status === 200 && cur.json?.context?.uri === uri && cur.json?.device?.id === device.id;
    const q = `?device_id=${encodeURIComponent(device.id)}`;
    // אם הפלייליסט כבר נטען במכשיר הזה, ממשיכים מאיפה שעצרנו בהפסקה הקודמת
    const r = await api('PUT', `/me/player/play${q}`, sameContext ? undefined : { context_uri: uri });
    if (!r.ok) {
      const reason = r.json?.error?.reason || r.json?.error?.message || r.status;
      return { ok: false, error: `ספוטיפיי לא התחיל לנגן (${reason}).` };
    }
    if (!sameContext && settings.shuffle) {
      await api('PUT', `/me/player/shuffle?state=true&device_id=${encodeURIComponent(device.id)}`).catch(() => {});
    }
    return { ok: true, note: `api:${sameContext ? 'resume' : 'start'}:${device.name}` };
  } catch (e) {
    return { ok: false, error: apiError(e) };
  }
}

// האם ספוטיפיי באמת מנגן (204 = שום דבר לא מנגן)
export async function isPlaying() {
  try {
    const r = await api('GET', '/me/player');
    if (r.status === 204) return { known: true, playing: false };
    if (!r.ok) return { known: false, playing: false };
    return { known: true, playing: Boolean(r.json?.is_playing) };
  } catch {
    return { known: false, playing: false };
  }
}

export async function pause() {
  try {
    const r = await api('PUT', '/me/player/pause');
    // 403 כשכבר מושהה, 404 כשאין מכשיר פעיל: בשני המקרים אין מה לעצור
    if (r.ok || r.status === 403 || r.status === 404) return { ok: true, note: `api:pause:${r.status}` };
    return { ok: false, error: `ספוטיפיי לא עצר (${r.status}).` };
  } catch (e) {
    return { ok: false, error: apiError(e) };
  }
}
