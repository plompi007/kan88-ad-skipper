// מסמך נסתר של התוסף: מאזין לשמע של לשונית כאן 88 (אחרי שאישרת בלחיצה),
// משמיע אותו כרגיל ברמקולים, ומשתיק אותו בזמן הפסקה.
let ctx = null;
let out = null;
let stream = null;
let listener = null;

function stop() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  if (ctx) ctx.close().catch(() => {});
  ctx = out = stream = listener = null;
}

async function start(streamId, muted) {
  stop();
  stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  });
  ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);
  out = ctx.createGain();
  out.gain.value = muted ? 0 : 1;
  src.connect(out);
  out.connect(ctx.destination); // בלי זה הלשונית שותקת בזמן ההאזנה

  const proc = ctx.createScriptProcessor(2048, 1, 1);
  const silent = ctx.createGain();
  silent.gain.value = 0;
  listener = new KanFP.Listener(ctx.sampleRate, 2048);
  let sinceSend = 0;
  proc.onaudioprocess = (e) => {
    if (!listener) return;
    listener.push(e.inputBuffer.getChannelData(0));
    sinceSend += e.inputBuffer.length;
    if (sinceSend >= ctx.sampleRate) {
      sinceSend = 0;
      const { hashes, peakDb } = listener.take();
      chrome.runtime.sendMessage({ type: 'audio-hashes', source: 'tab', hashes, peakDb, sampleRate: ctx.sampleRate }).catch(() => {});
    }
  };
  src.connect(proc);
  proc.connect(silent);
  silent.connect(ctx.destination);
  stream.getAudioTracks()[0]?.addEventListener('ended', () => {
    stop();
    chrome.runtime.sendMessage({ type: 'tab-capture-ended' }).catch(() => {});
  });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return;
  (async () => {
    if (msg.type === 'offscreen-start') {
      await start(msg.streamId, msg.muted);
      return { ok: true };
    }
    if (msg.type === 'offscreen-mute') {
      if (out) out.gain.value = msg.muted ? 0 : 1;
      return { ok: Boolean(out) };
    }
    if (msg.type === 'offscreen-stop') {
      stop();
      return { ok: true };
    }
    return {};
  })()
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
  return true;
});
