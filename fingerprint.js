// טביעת אצבע קולית קטנה, כדי לזהות פרסומות וג'ינגלים שכבר נשמעו.
// השמע מחולק לפריימים של כ-43ms. כל פריים הופך למספר של 32 ביט לפי צורת הספקטרום
// (איזה פס תדר חזק מהשכן שלו, יחסית לחציון). השוואה בין קטעים = אחוז הביטים השונים (BER):
// אותו קטע שמע נותן BER נמוך (בבדיקות 0.04-0.15), שמע אחר נותן סביב 0.4-0.5.
(function (root) {
  const NBANDS = 33;
  const FMIN = 300;
  const FMAX = 3000;
  const FFT_SIZE = 4096;
  const SILENT_DB = -90; // פריים שקט מזה לא נכנס לטביעה

  function makeBands(sampleRate, fftSize = FFT_SIZE) {
    const binHz = sampleRate / fftSize;
    const bands = [];
    for (let i = 0; i < NBANDS; i++) {
      const lo = FMIN * Math.pow(FMAX / FMIN, i / NBANDS);
      const hi = FMIN * Math.pow(FMAX / FMIN, (i + 1) / NBANDS);
      const a = Math.max(1, Math.floor(lo / binHz));
      const b = Math.max(a + 1, Math.ceil(hi / binHz));
      bands.push([a, b]);
    }
    return bands;
  }

  // dB לכל bin ← אנרגיה בדציבלים לכל פס
  function bandEnergies(db, bands, out) {
    for (let i = 0; i < bands.length; i++) {
      const [a, b] = bands[i];
      let sum = 0;
      for (let k = a; k < b; k++) {
        const v = db[k];
        sum += v === -Infinity ? 0 : Math.pow(10, v / 10);
      }
      out[i] = 10 * Math.log10(sum / (b - a) + 1e-20);
    }
    return out;
  }

  // ביט m = האם ההפרש בין פס m לפס m+1 גדול מהחציון של כל ההפרשים בפריים.
  // לא תלוי בעוצמת השמע ולא רגיש לתזמון המדויק של הפריים.
  const diffs = new Float32Array(NBANDS - 1);
  const sorted = new Float32Array(NBANDS - 1);
  function hashFrame(cur) {
    for (let m = 0; m < NBANDS - 1; m++) diffs[m] = cur[m] - cur[m + 1];
    sorted.set(diffs);
    sorted.sort();
    const med = sorted[(NBANDS - 1) >> 1];
    let h = 0;
    for (let m = 0; m < NBANDS - 1; m++) if (diffs[m] > med) h |= 1 << m;
    return h >>> 0;
  }

  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      const wr0 = Math.cos(ang), wi0 = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let wr = 1, wi = 0;
        for (let j = 0; j < len / 2; j++) {
          const a = i + j, b = a + len / 2;
          const vr = re[b] * wr - im[b] * wi;
          const vi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - vr; im[b] = im[a] - vi;
          re[a] += vr; im[a] += vi;
          const t = wr * wr0 - wi * wi0;
          wi = wr * wi0 + wi * wr0;
          wr = t;
        }
      }
    }
  }

  // מקבל דגימות שמע (מונו) בכל גודל, ומוציא טביעה כל hop דגימות.
  class Listener {
    constructor(sampleRate, hop = 2048) {
      this.sampleRate = sampleRate;
      this.hop = hop;
      this.ring = new Float32Array(FFT_SIZE);
      this.filled = 0;
      this.sinceHop = 0;
      this.bands = makeBands(sampleRate, FFT_SIZE);
      this.win = Float32Array.from({ length: FFT_SIZE }, (_, i) =>
        0.42 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE) + 0.08 * Math.cos((4 * Math.PI * i) / FFT_SIZE));
      this.re = new Float64Array(FFT_SIZE);
      this.im = new Float64Array(FFT_SIZE);
      this.db = new Float32Array(FFT_SIZE / 2);
      this.energy = new Float32Array(NBANDS);
      this.pos = 0;
      this.hashes = []; // מספרים, או null לפריים שקט
      this.peakDb = -Infinity;
    }

    push(samples) {
      for (let i = 0; i < samples.length; i++) {
        this.ring[this.pos] = samples[i];
        this.pos = (this.pos + 1) % FFT_SIZE;
        if (this.filled < FFT_SIZE) this.filled++;
        if (++this.sinceHop >= this.hop) {
          this.sinceHop = 0;
          if (this.filled === FFT_SIZE) this.frame();
        }
      }
    }

    frame() {
      const { re, im, win, ring } = this;
      for (let i = 0; i < FFT_SIZE; i++) {
        re[i] = ring[(this.pos + i) % FFT_SIZE] * win[i];
        im[i] = 0;
      }
      fft(re, im);
      for (let k = 0; k < FFT_SIZE / 2; k++) {
        this.db[k] = 20 * Math.log10(Math.hypot(re[k], im[k]) / FFT_SIZE + 1e-12);
      }
      bandEnergies(this.db, this.bands, this.energy);
      let peak = -Infinity;
      for (let m = 0; m < NBANDS; m++) if (this.energy[m] > peak) peak = this.energy[m];
      if (peak > this.peakDb) this.peakDb = peak;
      this.hashes.push(peak < SILENT_DB ? null : hashFrame(this.energy));
    }

    // מוציא את מה שנאסף מאז הקריאה הקודמת
    take() {
      const out = { hashes: this.hashes, peakDb: this.peakDb };
      this.hashes = [];
      this.peakDb = -Infinity;
      return out;
    }
  }

  function popcount(x) {
    x -= (x >>> 1) & 0x55555555;
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    x = (x + (x >>> 4)) & 0x0f0f0f0f;
    return (x * 0x01010101) >>> 24;
  }

  // ההתאמה הטובה ביותר של חלון (K פריימים) בתוך קטע מהספרייה. מחזיר { ber, offset }.
  function bestInSegment(win, seg, step = 2) {
    const K = win.length;
    if (seg.length < K) return { ber: 1, offset: -1 };
    let best = 1;
    let bestOff = -1;
    const scan = (off) => {
      let diff = 0;
      const limit = best * K * 32;
      for (let i = 0; i < K; i++) {
        diff += popcount((win[i] ^ seg[off + i]) >>> 0);
        if (diff > limit) return;
      }
      const ber = diff / (K * 32);
      if (ber < best) {
        best = ber;
        bestOff = off;
      }
    };
    for (let off = 0; off + K <= seg.length; off += step) scan(off);
    if (bestOff >= 0) {
      for (let off = Math.max(0, bestOff - step + 1); off <= Math.min(seg.length - K, bestOff + step - 1); off++) scan(off);
    }
    return { ber: best, offset: bestOff };
  }

  function bestMatch(win, library) {
    let best = { ber: 1, offset: -1, segment: -1 };
    for (let s = 0; s < library.length; s++) {
      const r = bestInSegment(win, library[s].hashes);
      if (r.ber < best.ber) best = { ...r, segment: s };
    }
    return best;
  }

  function encode(u32) {
    const bytes = new Uint8Array(u32.buffer, u32.byteOffset, u32.byteLength);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  function decode(b64) {
    const s = atob(b64);
    const bytes = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    return new Uint32Array(bytes.buffer, 0, bytes.length >> 2);
  }

  root.KanFP = { NBANDS, FFT_SIZE, makeBands, bandEnergies, hashFrame, fft, Listener, popcount, bestInSegment, bestMatch, encode, decode };
})(typeof globalThis !== 'undefined' ? globalThis : this);
