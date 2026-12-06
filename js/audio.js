/* AudioKit: read the sound track of an audio or video file and hand it over as mono samples. */
(function (root) {
  'use strict';
  const AK = {};
  const TARGET = 22050;

  AK.decode = async function (file) {
    const AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) throw new Error('このブラウザーは音声の読み込みに対応していません');
    const data = await file.arrayBuffer();
    const ctx = new AC();
    try {
      return await new Promise((res, rej) => {
        const p = ctx.decodeAudioData(data, res, rej);
        if (p && p.catch) p.catch(rej);
      });
    } finally { try { ctx.close(); } catch (e) { /* already closed */ } }
  };

  // mono samples of a stretch of the recording at any sample rate; speed > 1 plays it faster (and higher)
  AK.render = async function (buf, startSec, endSec, rate, speed) {
    rate = rate || TARGET; speed = speed || 1;
    const s0 = Math.max(0, startSec || 0), s1 = Math.min(buf.duration, endSec || buf.duration);
    const len = Math.max(1, Math.floor((s1 - s0) * rate / speed));
    const OAC = root.OfflineAudioContext || root.webkitOfflineAudioContext;
    try {
      const off = new OAC(1, len, rate);
      const src = off.createBufferSource();
      src.buffer = buf; src.playbackRate.value = speed; src.connect(off.destination); src.start(0, s0, s1 - s0);
      const out = await off.startRendering();
      return out.getChannelData(0);
    } catch (e) {
      return manual(buf, s0, s1, rate, speed);
    }
  };
  AK.toMono = (buf, startSec, endSec) => AK.render(buf, startSec, endSec, TARGET, 1);

  // fallback for browsers that refuse the offline context: windowed-sinc resampling
  function manual(buf, s0, s1, rate, speed) {
    rate = rate || TARGET; speed = speed || 1;
    const sr = buf.sampleRate, n0 = Math.floor(s0 * sr), n1 = Math.min(buf.length, Math.ceil(s1 * sr));
    const mono = new Float32Array(n1 - n0), nch = buf.numberOfChannels;
    for (let c = 0; c < nch; c++) { const d = buf.getChannelData(c); for (let i = n0; i < n1; i++) mono[i - n0] += d[i] / nch; }
    const ratio = sr * speed / rate;
    if (Math.abs(ratio - 1) < 1e-9) return mono;
    const cutoff = Math.min(1, 1 / ratio) * 0.92, span = Math.ceil(8 / cutoff);
    const out = new Float32Array(Math.floor(mono.length / ratio));
    for (let i = 0; i < out.length; i++) {
      const x = i * ratio, c = Math.floor(x); let acc = 0, ws = 0;
      for (let k = c - span + 1; k <= c + span; k++) {
        if (k < 0 || k >= mono.length) continue;
        const d = (k - x) * cutoff, w = (d === 0 ? 1 : Math.sin(Math.PI * d) / (Math.PI * d)) * (0.5 + 0.5 * Math.cos(Math.PI * (k - x) / span));
        acc += mono[k] * w; ws += w;
      }
      out[i] = ws ? acc / ws : 0;
    }
    return out;
  }
  AK._manual = manual;
  AK.TARGET = TARGET;
  root.AudioKit = AK;
})(typeof globalThis !== 'undefined' ? globalThis : this);
