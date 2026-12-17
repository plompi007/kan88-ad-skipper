// זיהוי לפי הצליל: ספרייה של טביעות אצבע של פרסומות וג'ינגלים שנלמדו מהלחיצות שלך.
// כשהרדיו משמיע משהו שכבר נלמד, התוסף עובר לספוטיפיי. כשכבר כמה שניות לא נשמע שום דבר מוכר,
// הוא חוזר לרדיו. נשמרות רק טביעות (מספרים), לא שמע.
import './fingerprint.js';

const FP = globalThis.KanFP;
const K = 60; // חלון השוואה: 60 פריימים, כ-2.6 שניות
const RECENT_MAX = 1200; // כ-50 שניות אחרונות
const PRE_ROLL = 70; // כ-3 שניות לפני הלחיצה, כדי שההקלטה שפותחת את ההפסקה תיכנס גם בלחיצה מאוחרת
const TRIM_END = 117; // כ-5 שניות לפני הלחיצה על חזרה (שם כבר חזר שיר)
const MIN_SEGMENT = 140; // קטע קצר מ-6 שניות לא נשמר
const LIB_MAX = 56000; // כ-40 דקות של פרסומות
const FALSE_ALARM_SEC = 30;
const SILENT_SEC = 10;
const EDGE = 350; // כ-15 שניות: תחילת קטע שנלמד בלחיצה = פתיחת הפסקה, סופו = סוף הפסקה
const DEFAULT_BREAK_SEC = 150;

let lib = null; // [{ id, created, hashes: Uint32Array }]
let recent = [];
let collect = null;
let tail = null; // אחרי חזרה לרדיו: מה שנשמע מאז, למקרה שזו הייתה פרסומת חדשה באמצע הפסקה
const TAIL_SEC = 60;
let lastBatchAt = 0;
const audio = {
  source: '', // element | tab
  status: 'none', // none | ok | silent
  silentSince: 0,
  heardSince: 0,
  lastBer: 1,
  streak: 0,
  lastMatchAt: 0,
  lastMatch: null,
  lastMatchPos: '', // start | mid | end: איפה בהפסקה נמצא הצליל המוכר האחרון
};
let breakLens = null;
let cleanedNote = null; // מה נמחק בניקוי של גרסה 1.4, לרישום ביומן

async function loadLib() {
  if (lib) return lib;
  const { adLibrary = [] } = await chrome.storage.local.get('adLibrary');
  lib = adLibrary.map((s) => ({ id: s.id, created: s.created, kind: s.kind || 'auto', hashes: FP.decode(s.b64) }));
  // ניקוי חד-פעמי בגרסה 1.4: הלמידה האוטומטית למדה גם שירים, והקטעים שסומנו כללו קצת שיר בקצוות
  const { libCleanedV14 } = await chrome.storage.local.get('libCleanedV14');
  if (!libCleanedV14) {
    const before = libFrames();
    lib = lib
      .filter((s) => s.kind === 'manual')
      .map((s) => ({ ...s, hashes: s.hashes.slice(70, Math.max(70, s.hashes.length - 70)) }))
      .filter((s) => s.hashes.length >= MIN_SEGMENT);
    await saveLib();
    await chrome.storage.local.set({ libCleanedV14: true });
    cleanedNote = { before: Math.round(before * 0.043), after: Math.round(libFrames() * 0.043) };
  }
  return lib;
}

async function saveLib() {
  let total = lib.reduce((n, s) => n + s.hashes.length, 0);
  while (total > LIB_MAX && lib.length > 1) total -= lib.shift().hashes.length;
  await chrome.storage.local.set({
    adLibrary: lib.map((s) => ({ id: s.id, created: s.created, kind: s.kind, b64: FP.encode(s.hashes) })),
  });
}

function libFrames() {
  return lib ? lib.reduce((n, s) => n + s.hashes.length, 0) : 0;
}

async function addSegment(frames, log, why) {
  if (frames.length < MIN_SEGMENT) return;
  await loadLib();
  lib.push({ id: Date.now(), created: Date.now(), kind: why === 'manual' ? 'manual' : 'auto', hashes: Uint32Array.from(frames) });
  await saveLib();
  await log('learned', { seconds: Math.round(frames.length * 0.043), note: why, total: Math.round(libFrames() * 0.043) });
}

// מוחק מהספרייה את האזור שגרם לזיהוי שגוי
async function removeAround(match, log) {
  await loadLib();
  const i = lib.findIndex((s) => s.id === match?.id);
  if (i < 0) return;
  const seg = lib[i];
  const a = Math.max(0, match.offset - 40);
  const b = Math.min(seg.hashes.length, match.offset + K + 40);
  const parts = [seg.hashes.slice(0, a), seg.hashes.slice(b)].filter((p) => p.length >= MIN_SEGMENT);
  // אחרי חיתוך כבר לא ידוע איפה בהפסקה נמצא כל חלק
  lib.splice(i, 1, ...parts.map((h, j) => ({ id: seg.id + j + 1, created: seg.created, kind: 'cut', hashes: h })));
  await saveLib();
  await log('unlearned', { seconds: Math.round((b - a) * 0.043) });
}

// מגיעה מנה של טביעות (כל שנייה)
export async function onHashes(msg, { log, kanPlaying }) {
  const now = Date.now();
  lastBatchAt = now;
  audio.source = msg.source;
  const heard = (msg.hashes || []).filter((h) => h !== null);

  // האם בכלל שומעים משהו
  if (!heard.length && kanPlaying) {
    if (!audio.silentSince) audio.silentSince = now;
    if (now - audio.silentSince >= SILENT_SEC * 1000 && audio.status !== 'silent') {
      audio.status = 'silent';
      await log('audio-silent', { note: msg.source });
    }
  } else if (heard.length) {
    audio.silentSince = 0;
    if (audio.status !== 'ok') {
      audio.status = 'ok';
      audio.heardSince = now;
      await log('audio-ok', { note: msg.source });
    }
  }

  recent.push(...heard);
  if (recent.length > RECENT_MAX) recent = recent.slice(-RECENT_MAX);
  if (collect) collect.frames.push(...heard);
  if (tail) {
    if (now - tail.at > TAIL_SEC * 1000) tail = null;
    else tail.frames.push(...heard);
  }

  await loadLib();
  if (cleanedNote) {
    await log('library-cleaned', { note: `${cleanedNote.before}s -> ${cleanedNote.after}s` });
    cleanedNote = null;
  }
  let matched = false;
  if (lib.length && recent.length >= K && heard.length) {
    const win = Uint32Array.from(recent.slice(-K));
    const m = FP.bestMatch(win, lib);
    audio.lastBer = m.ber;
    matched = m.ber < (msg.threshold ?? 0.25);
    if (matched) {
      const seg = lib[m.segment];
      audio.lastMatch = { id: seg.id, offset: m.offset, ber: m.ber };
      audio.lastMatchPos =
        seg.kind !== 'manual' ? 'mid' : m.offset < EDGE ? 'start' : m.offset + K > seg.hashes.length - EDGE ? 'end' : 'mid';
    }
  } else if (!heard.length) {
    return { matched: false, heard: false };
  }

  if (matched) {
    audio.streak++;
    audio.lastMatchAt = now;
    if (collect) {
      // קטע שלא זוהה בין שתי פרסומות מוכרות הוא כנראה פרסומת חדשה: שומרים אותו
      if (collect.unmatchedFrom >= 0) {
        const run = collect.frames.length - K - collect.unmatchedFrom;
        if (run > 0) collect.newRuns.push([collect.unmatchedFrom, collect.frames.length - K]);
      }
      collect.unmatchedFrom = -1;
      collect.lastMatchedLen = collect.frames.length;
    }
  } else {
    audio.streak = 0;
    if (collect && collect.unmatchedFrom < 0) collect.unmatchedFrom = collect.frames.length;
  }
  return { matched, heard: true };
}

export function info() {
  return {
    ...audio,
    listening: Date.now() - lastBatchAt < 5000,
    learnedSec: Math.round(libFrames() * 0.043),
    learnedBreaks: breakLens ? breakLens.length : 0,
    typicalSec: breakLens && breakLens.length ? [...breakLens].sort((a, b) => a - b)[breakLens.length >> 1] : DEFAULT_BREAK_SEC,
    segments: lib ? lib.length : 0,
  };
}

export async function ensureLoaded() {
  await loadLib();
  await loadBreakLens();
}

export function streak() {
  return audio.streak;
}

export function secondsSinceMatch() {
  return audio.lastMatchAt ? (Date.now() - audio.lastMatchAt) / 1000 : Infinity;
}

export function lastMatchPos() {
  return audio.lastMatchPos;
}

async function loadBreakLens() {
  if (!breakLens) ({ breakLens = [] } = await chrome.storage.local.get('breakLens'));
  return breakLens;
}

// האורך הרגיל של הפסקה, לפי ההפסקות שסימנת בלחיצה (חציון של 10 האחרונות)
export async function learnedBreakCount() {
  return (await loadBreakLens()).length;
}

export async function typicalBreakSec() {
  const arr = [...(await loadBreakLens())].sort((a, b) => a - b);
  return arr.length ? arr[arr.length >> 1] : DEFAULT_BREAK_SEC;
}

export function isHearing() {
  return Date.now() - lastBatchAt < 5000 && audio.status === 'ok';
}

export async function breakStarted(reason, log, { autoLearn = false } = {}) {
  // חזרתי לרדיו באמצע הפסקה (פרסומת שלא הכרתי) ומיד נשמעה שוב פרסומת מוכרת:
  // מה שהיה ביניהן הוא כנראה פרסומת חדשה, אז לומדים אותו
  if (autoLearn && reason === 'sound' && tail && Date.now() - tail.at <= TAIL_SEC * 1000) {
    await addSegment(tail.frames.slice(0, Math.max(0, tail.frames.length - K)), log, 'new-between-breaks');
  }
  tail = null;
  collect = {
    reason,
    start: Date.now(),
    frames: reason === 'manual' ? recent.slice(-PRE_ROLL) : recent.slice(-K),
    trigger: reason === 'sound' ? audio.lastMatch : null,
    lastMatchedLen: reason === 'sound' ? K : 0,
    unmatchedFrom: -1,
    newRuns: [],
  };
  if (reason !== 'sound') audio.lastMatchAt = Date.now(); // נותן לחלון החזרה להתחיל מעכשיו
}

export async function breakEnded(endReason, log, { autoLearn = false } = {}) {
  const c = collect;
  collect = null;
  audio.streak = 0;
  if (!c) return;
  const secs = (Date.now() - c.start) / 1000;

  if (c.reason === 'sound') {
    // חזרת לרדיו בלחיצה מהר אחרי זיהוי: זה היה זיהוי שגוי
    if (endReason === 'manual' && secs < FALSE_ALARM_SEC) {
      await log('false-alarm', { seconds: Math.round(secs) });
      await removeAround(c.trigger, log);
      return;
    }
    if (!autoLearn) return;
    for (const [a, b] of c.newRuns) await addSegment(c.frames.slice(Math.max(0, a - 23), b + 23), log, 'new-in-break');
    if (endReason === 'sound-ended' && c.unmatchedFrom >= 0) {
      tail = { at: Date.now(), frames: c.frames.slice(Math.max(0, c.unmatchedFrom - 23)) };
    }
    return;
  }

  if (c.reason === 'manual' && (endReason === 'manual' || endReason === 'new-song')) {
    await addSegment(c.frames.slice(0, Math.max(0, c.frames.length - TRIM_END)), log, 'manual');
    if (endReason === 'manual' && secs >= 20 && secs <= 600) {
      await loadBreakLens();
      breakLens.push(Math.round(secs));
      while (breakLens.length > 10) breakLens.shift();
      await chrome.storage.local.set({ breakLens });
    }
  }
}

export async function forget(log) {
  lib = [];
  breakLens = [];
  await chrome.storage.local.set({ adLibrary: [], breakLens: [] });
  await log('forgot-all', {});
}

// לבדיקות בלבד
export const _test = { reset: () => { lib = null; breakLens = null; recent = []; collect = null; tail = null; Object.assign(audio, { status: 'none', streak: 0, lastMatchAt: 0, lastMatch: null, silentSince: 0 }); } };
