// שליטה בנגן של ספוטיפיי בדפדפן (open.spotify.com) במצב "לשונית ספוטיפיי".
// לוחץ על כפתור הפעלה/השהיה של הנגן עצמו. לא קורא ולא שומר שום מידע מהחשבון.
(() => {
  const PLAY_PAUSE = '[data-testid="control-button-playpause"]';
  const BIG_PLAY = '[data-testid="action-bar-row"] [data-testid="play-button"]';

  function mediaPlaying() {
    for (const m of document.querySelectorAll('audio, video')) {
      if (!m.paused && !m.ended) return true;
    }
    return false;
  }

  function buttonSaysPause(btn) {
    const label = (btn?.getAttribute('aria-label') || '').toLowerCase();
    return /pause|השה|השהיה|עצור/.test(label);
  }

  function isPlaying() {
    const btn = document.querySelector(PLAY_PAUSE);
    if (btn) return buttonSaysPause(btn);
    return mediaPlaying();
  }

  function hasSomethingLoaded() {
    const w = document.querySelector('[data-testid="now-playing-widget"]');
    return Boolean(w && w.textContent.trim());
  }

  function play(playlistPath) {
    if (isPlaying()) return { ok: true, note: 'already-playing' };
    const onPlaylist = playlistPath && location.pathname.replace(/^\/intl-[a-z]+/, '').startsWith(playlistPath);
    // אם שום דבר לא נטען בנגן, מתחילים את הפלייליסט מהכפתור הגדול שבעמוד שלו
    if (!hasSomethingLoaded() && onPlaylist) {
      const big = document.querySelector(BIG_PLAY);
      if (big) {
        big.click();
        return { ok: true, note: 'big-play' };
      }
    }
    const btn = document.querySelector(PLAY_PAUSE);
    if (btn && !btn.disabled) {
      btn.click();
      return { ok: true, note: 'resume' };
    }
    const big = document.querySelector(BIG_PLAY);
    if (big) {
      big.click();
      return { ok: true, note: 'big-play-fallback' };
    }
    return { ok: false, note: 'no-button' };
  }

  function pause() {
    if (!isPlaying()) return { ok: true, note: 'already-paused' };
    const btn = document.querySelector(PLAY_PAUSE);
    if (btn) {
      btn.click();
      return { ok: true, note: 'paused' };
    }
    return { ok: false, note: 'no-button' };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'spotify-play') {
      sendResponse(play(msg.playlistPath));
      // בדיקה חוזרת אחרי שנייה וחצי: אם הדפדפן חסם ניגון אוטומטי, מדווחים
      setTimeout(() => {
        chrome.runtime.sendMessage({ type: 'spotify-tab-status', playing: isPlaying() }).catch(() => {});
      }, 1500);
    } else if (msg?.type === 'spotify-pause') {
      sendResponse(pause());
    } else if (msg?.type === 'spotify-status') {
      sendResponse({ playing: isPlaying(), loaded: hasSomethingLoaded() });
    }
  });
})();
