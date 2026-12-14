// מאזין לשמע של נגן כאן 88 בתוך העמוד, והופך אותו לטביעת אצבע קולית (בלי להקליט ובלי לשמור שמע).
// הטביעות נשלחות לרקע של התוסף פעם בשנייה, ושם משווים אותן לפרסומות שכבר נלמדו.
(() => {
  let media = null;
  let ctx = null;
  let listener = null;
  let disabled = false; // כשהתוסף מאזין דרך לשונית שלמה, לא צריך את ההאזנה כאן

  function send(msg) {
    try {
      chrome.runtime.sendMessage(msg).catch(() => {});
    } catch {
      // התוסף נטען מחדש, העמוד הזה כבר לא מחובר אליו
      stop();
    }
  }

  function stop() {
    if (ctx) ctx.close().catch(() => {});
    ctx = null;
    listener = null;
    media = null;
  }

  function findPlaying() {
    for (const m of document.querySelectorAll('audio, video')) {
      if (!m.paused && !m.ended) return m;
    }
    return null;
  }

  function attach(el) {
    if (disabled || !el || el === media) return;
    stop();
    let stream;
    try {
      stream = el.captureStream ? el.captureStream() : null;
    } catch (e) {
      send({ type: 'audio-error', source: 'element', error: String(e?.message || e) });
      return;
    }
    if (!stream) {
      send({ type: 'audio-error', source: 'element', error: 'no-captureStream' });
      return;
    }
    media = el;
    const connect = () => {
      if (ctx || media !== el || !stream.getAudioTracks().length) return;
      ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(2048, 1, 1);
      const silent = ctx.createGain();
      silent.gain.value = 0;
      listener = new KanFP.Listener(ctx.sampleRate, 2048);
      let sinceSend = 0;
      proc.onaudioprocess = (e) => {
        if (!listener) return;
        listener.push(e.inputBuffer.getChannelData(0));
        sinceSend += e.inputBuffer.length;
        // שולחים מתוך אירוע השמע ולא מטיימר, כי טיימרים בלשונית ברקע מואטים
        if (sinceSend >= ctx.sampleRate) {
          sinceSend = 0;
          const { hashes, peakDb } = listener.take();
          send({ type: 'audio-hashes', source: 'element', hashes, peakDb, sampleRate: ctx.sampleRate });
        }
      };
      src.connect(proc);
      proc.connect(silent);
      silent.connect(ctx.destination);
      ctx.resume().catch(() => {});
    };
    stream.addEventListener('addtrack', connect);
    connect();
  }

  function check() {
    if (disabled) return;
    const el = findPlaying();
    if (el) attach(el);
    else if (ctx && ctx.state === 'suspended') ctx.resume().catch(() => {});
  }

  document.addEventListener('play', (e) => attach(e.target), true);
  document.addEventListener('playing', (e) => attach(e.target), true);
  setInterval(check, 3000);
  check();

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'listen-element') {
      disabled = !msg.on;
      if (disabled) stop();
      else check();
    }
  });
})();
