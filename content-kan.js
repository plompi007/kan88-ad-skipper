// קורא מהעמוד של כאן מה מתנגן עכשיו ושולח לרקע של התוסף.
// התוסף לא מנגן ולא משנה כלום בעמוד הזה, רק קורא טקסט ובודק אם הנגן פועל.
(() => {
  const ZW = /[​‌‍⁠﻿‎‏]/g;

  function clean(text) {
    return (text || '')
      .replace(ZW, '')
      .replace(/\s+/g, ' ')
      .replace(/^\s*[-–—:]+\s*/, '')
      .replace(/\s*[-–—]+\s*$/, '')
      .trim();
  }

  // מחפש אלמנט שהטקסט שלו הוא בדיוק התווית, ומחזיר את הטקסט שאחריה
  function textAfterLabel(label) {
    // בוחרים את האלמנט העמוק ביותר שמתחיל בתווית
    let best = null;
    let bestLen = Infinity;
    for (const el of document.querySelectorAll('body *')) {
      if (el.children.length > 3) continue;
      if (el.closest('script,style,noscript')) continue;
      const own = clean(el.textContent);
      if (!own.startsWith(label) || own.length > 200) continue;
      if (own.length <= bestLen) {
        best = el;
        bestLen = own.length;
      }
    }
    if (!best) return { found: false, text: '' };
    // מקרה א: התווית והשיר באותו אלמנט ("עכשיו מנגן: אמן - שיר")
    const rest = clean(clean(best.textContent).slice(label.length));
    if (rest) return { found: true, text: rest };
    // מקרה ב: השיר באח הבא
    const sib = best.nextElementSibling;
    return { found: true, text: sib ? clean(sib.textContent) : '' };
  }

  function readSong() {
    // 1. נגן התחתון שנפתח אחרי לחיצה על הפעלה: "השיר המתנגן"
    const bar = textAfterLabel('השיר המתנגן');
    if (bar.found) return { song: bar.text, source: 'player-bar' };

    // 2. רכיב now-playing של ערוץ 88 (מזהה ערוץ 4)
    const box = document.querySelector('.now-playing[data-channel-id="4"]');
    if (box) {
      const a = clean(box.querySelector('.artist-name')?.textContent);
      const s = clean(box.querySelector('.song-name')?.textContent);
      const text = a && s ? `${a} - ${s}` : clean(a || s);
      return { song: text, source: 'now-playing-4' };
    }

    // 3. הכותרת בעמוד: "עכשיו מנגן:"
    const head = textAfterLabel('עכשיו מנגן:');
    if (head.found) return { song: head.text, source: 'page-header' };

    return { song: '', source: 'none' };
  }

  function readProgram() {
    const info = document.getElementById('live-item-info-4504');
    if (info) return clean(info.innerText).slice(0, 120);
    const h = [...document.querySelectorAll('h1')].find((x) => clean(x.textContent) === 'שידור חי');
    const next = h?.nextElementSibling;
    if (next) {
      const parts = next.children.length ? [...next.children].map((c) => clean(c.textContent)) : [clean(next.textContent)];
      return parts.filter(Boolean).join(' · ').slice(0, 120);
    }
    return '';
  }

  function isPlaying() {
    const media = document.querySelectorAll('audio, video');
    for (const m of media) {
      if (!m.paused && !m.ended && m.readyState > 1) return true;
    }
    return false;
  }

  function isKan88Page() {
    const url = location.href;
    if (/kan-88|stationid=4\b|kan88/i.test(url)) return true;
    // נגן תחתון שמציג את כאן 88
    const logo = document.querySelector('img[alt*="88"]');
    return Boolean(logo && isPlaying());
  }

  let last = '';
  function report(force) {
    const { song, source } = readSong();
    const payload = {
      type: 'kan-state',
      song,
      source,
      program: readProgram(),
      playing: isPlaying(),
      kan88: isKan88Page(),
      url: location.href,
    };
    const key = JSON.stringify([payload.song, payload.program, payload.playing, payload.kan88]);
    if (!force && key === last) {
      // דופק כדי שהרקע ימשיך לספור זמן גם כשאין שינוי
      chrome.runtime.sendMessage({ type: 'kan-heartbeat', playing: payload.playing }).catch(() => {});
      return;
    }
    last = key;
    chrome.runtime.sendMessage(payload).catch(() => {});
  }

  let timer = null;
  const obs = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => report(false), 400);
  });
  obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  document.addEventListener('play', () => report(true), true);
  document.addEventListener('pause', () => report(true), true);
  setInterval(() => report(false), 3000);
  report(true);

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'kan-read') {
      const { song, source } = readSong();
      sendResponse({ song, source, program: readProgram(), playing: isPlaying() });
    }
  });
})();
