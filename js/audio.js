/* AudioKit: read the sound track of an audio or video file and hand it over as mono samples. */
(function (root) {
  'use strict';
  const AK = {};
  const TARGET = 22050;

  // ---- MP4 / MOV: lift only the sound track out of the file, so a large video never has to be held in memory ----
  const rd = (file, a, b) => file.slice(a, b).arrayBuffer();
  const fourcc = (dv, o) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
  function boxes(dv, a, b) {                            // the boxes between two offsets
    const out = [];
    while (a + 8 <= b) {
      let size = dv.getUint32(a), head = 8; const type = fourcc(dv, a + 4);
      if (size === 1) { if (a + 16 > b) break; size = dv.getUint32(a + 8) * 4294967296 + dv.getUint32(a + 12); head = 16; }
      else if (size === 0) size = b - a;
      if (size < head || a + size > b) break;
      out.push({ type, a: a + head, b: a + size });
      a += size;
    }
    return out;
  }
  const child = (dv, box, type) => boxes(dv, box.a, box.b).find(x => x.type === type);

  // the AAC settings that every frame header has to repeat
  function audioConfig(dv, box) {
    for (let o = box.a + 16; o + 12 < box.b; o++) {
      if (dv.getUint32(o) !== 0x65736473) continue;                                   // 'esds'
      let p = o + 8;
      const len = () => { let n = 0; for (let i = 0; i < 4; i++) { const c = dv.getUint8(p++); n = (n << 7) | (c & 127); if (!(c & 128)) break; } return n; };
      if (dv.getUint8(p++) !== 3) return null;
      len(); p += 2; const fl = dv.getUint8(p++);
      if (fl & 0x80) p += 2;
      if (fl & 0x40) p += 1 + dv.getUint8(p);
      if (fl & 0x20) p += 2;
      if (dv.getUint8(p++) !== 4) return null;
      len(); const kind = dv.getUint8(p); p += 13;
      if (kind !== 0x40 && kind !== 0x66 && kind !== 0x67 && kind !== 0x68) return null;   // AAC only
      if (dv.getUint8(p++) !== 5) return null;
      const n = len(); if (n < 2 || p + n > box.b) return null;
      let bit = 0;
      const bits = k => { let v = 0; for (let i = 0; i < k; i++, bit++) v = (v << 1) | ((dv.getUint8(p + (bit >> 3)) >> (7 - (bit & 7))) & 1); return v; };
      let type = bits(5); if (type === 31) type = 32 + bits(6);
      const fi = bits(4); if (fi === 15) return null;
      const ch = bits(4);
      if (type === 5 || type === 29) { if (bits(4) === 15) return null; type = bits(5); }  // the frames carry the core layer
      if (type < 1 || type > 4 || fi > 12 || ch < 1 || ch > 7) return null;
      return { profile: type - 1, fi, ch };
    }
    return null;
  }

  async function soundTrack(file) {
    let pos = 0, moov = null;
    for (let i = 0; i < 400 && pos + 8 <= file.size; i++) {                          // walk the top level without touching the media data
      const dv = new DataView(await rd(file, pos, Math.min(file.size, pos + 16)));
      if (dv.byteLength < 8) break;
      let size = dv.getUint32(0), head = 8; const type = fourcc(dv, 4);
      if (size === 1) { if (dv.byteLength < 16) break; size = dv.getUint32(8) * 4294967296 + dv.getUint32(12); head = 16; }
      else if (size === 0) size = file.size - pos;
      if (i === 0 && !/^(ftyp|moov|mdat|wide|free|skip|pnot)$/.test(type)) return null;   // not an MP4 or QuickTime file
      if (size < head) return null;
      if (type === 'moov') { moov = { a: pos + head, b: pos + size }; break; }
      pos += size;
    }
    if (!moov || moov.b > file.size || moov.b - moov.a > 96e6) return null;
    const dv = new DataView(await rd(file, moov.a, moov.b));
    for (const trak of boxes(dv, 0, dv.byteLength).filter(x => x.type === 'trak')) {
      const mdia = child(dv, trak, 'mdia'); if (!mdia) continue;
      const hdlr = child(dv, mdia, 'hdlr'); if (!hdlr || fourcc(dv, hdlr.a + 8) !== 'soun') continue;
      const mdhd = child(dv, mdia, 'mdhd'), minf = child(dv, mdia, 'minf'), stbl = minf && child(dv, minf, 'stbl');
      if (!mdhd || !stbl) continue;
      const scale = dv.getUint32(mdhd.a + (dv.getUint8(mdhd.a) === 1 ? 20 : 12));
      const g = t => child(dv, stbl, t);
      const stsd = g('stsd'), stts = g('stts'), stsc = g('stsc'), stsz = g('stsz'), stco = g('stco'), co64 = g('co64');
      if (!stsd || !stts || !stsc || !stsz || !(stco || co64) || !scale) continue;
      if (fourcc(dv, stsd.a + 12) !== 'mp4a') continue;                               // other codecs are left to the browser
      const cfg = audioConfig(dv, stsd); if (!cfg) continue;
      const uni = dv.getUint32(stsz.a + 4); let count = dv.getUint32(stsz.a + 8);
      if (!uni && stsz.a + 12 + 4 * count > stsz.b) continue;
      const size = i => uni || dv.getUint32(stsz.a + 12 + 4 * i);
      const nCh = dv.getUint32((stco || co64).a + 4);
      const chOff = c => stco ? dv.getUint32(stco.a + 8 + 4 * c) : dv.getUint32(co64.a + 8 + 8 * c) * 4294967296 + dv.getUint32(co64.a + 12 + 8 * c);
      const nSc = dv.getUint32(stsc.a + 4), offs = new Float64Array(count); let s = 0;
      for (let e = 0; e < nSc && s < count; e++) {
        const first = dv.getUint32(stsc.a + 8 + 12 * e) - 1, per = dv.getUint32(stsc.a + 12 + 12 * e);
        const next = e + 1 < nSc ? dv.getUint32(stsc.a + 8 + 12 * (e + 1)) - 1 : nCh;
        for (let c = first; c < next && c < nCh && s < count; c++) { let o = chOff(c); for (let k = 0; k < per && s < count; k++) { offs[s] = o; o += size(s); s++; } }
      }
      count = s;
      const nTs = dv.getUint32(stts.a + 4), start = new Float64Array(count + 1); let t = 0, i = 0;
      for (let e = 0; e < nTs && i < count; e++) { const n = dv.getUint32(stts.a + 8 + 8 * e), d = dv.getUint32(stts.a + 12 + 8 * e); for (let k = 0; k < n && i < count; k++) { start[i++] = t; t += d; } }
      for (; i <= count; i++) start[i] = t;
      if (count < 8 || t <= 0) continue;
      return { count, size, offs, start, scale, cfg };
    }
    return null;
  }

  // the wanted stretch of the sound track as a plain AAC stream (each frame behind its own small header)
  async function liftSound(file, tr, s0, s1) {
    const { count, start, scale, cfg } = tr;
    let i0 = 0; while (i0 < count - 1 && start[i0 + 1] / scale <= s0) i0++;
    i0 = Math.max(0, i0 - 3);                                                         // a short run-in for the decoder
    let i1 = i0; while (i1 < count && start[i1] / scale < s1 + 0.1) i1++;
    let bytes = 0;
    for (let i = i0; i < i1; i++) { const z = tr.size(i); if (z < 1 || z > 8184) return null; bytes += z + 7; }
    if (i1 - i0 < 8 || bytes > 300e6) return null;
    const out = new Uint8Array(bytes); let o = 0, i = i0;
    while (i < i1) {
      let j = i, end = tr.offs[i] + tr.size(i);                                       // frames lying side by side are read in one go
      while (j + 1 < i1 && tr.offs[j + 1] === end && end - tr.offs[i] < 4e6) { j++; end += tr.size(j); }
      if (end > file.size) return null;
      const run = new Uint8Array(await rd(file, tr.offs[i], end)); let p = 0;
      if (run.length !== end - tr.offs[i]) return null;
      for (; i <= j; i++) {
        const z = tr.size(i), len = z + 7;
        out[o] = 0xFF; out[o + 1] = 0xF1; out[o + 2] = (cfg.profile << 6) | (cfg.fi << 2) | (cfg.ch >> 2);
        out[o + 3] = ((cfg.ch & 3) << 6) | (len >> 11); out[o + 4] = (len >> 3) & 255; out[o + 5] = ((len & 7) << 5) | 0x1F; out[o + 6] = 0xFC;
        out.set(run.subarray(p, p + z), o + 7); o += len; p += z;
      }
    }
    return { data: out.buffer, offset: start[i0] / scale, total: start[count] / scale };
  }
  AK._soundTrack = soundTrack; AK._liftSound = liftSound;

  // decoding goes straight to the working rate where the browser allows: under half the memory of 48 kHz
  async function decodeBytes(data) {
    const AC = root.AudioContext || root.webkitAudioContext, OAC = root.OfflineAudioContext || root.webkitOfflineAudioContext;
    if (!AC && !OAC) throw new Error('このブラウザーは音声の読み込みに対応していません');
    let ctx = null, live = false;
    try { ctx = new OAC(1, 1, TARGET); } catch (e) { ctx = new AC(); live = true; }
    try {
      return await new Promise((res, rej) => {
        const p = ctx.decodeAudioData(data, res, rej);
        if (p && p.catch) p.catch(rej);
      });
    } finally { if (live) { try { ctx.close(); } catch (e) { /* already closed */ } } }
  }

  // Opens a recording for the stretch [startSec, endSec]. `offset` says where the returned buffer begins in the file,
  // `total` how long the whole recording is. A video's pictures are never read when its sound can be lifted out.
  AK.open = async function (file, startSec, endSec, opt) {
    opt = opt || {};
    let part = null;
    try { const tr = await soundTrack(file); if (tr) part = await liftSound(file, tr, Math.max(0, startSec || 0), endSec > 0 ? endSec : Infinity); } catch (e) { part = null; }
    if (part) {
      try { const buf = await decodeBytes(part.data); return { buf, offset: part.offset, total: Math.max(part.total, part.offset + buf.duration), lifted: true }; }
      catch (e) { /* this browser does not take the plain stream: read the file whole instead */ }
    }
    if (opt.maxWhole && file.size > opt.maxWhole) throw Object.assign(new Error('too big to read whole'), { tooBig: true });
    const buf = await decodeBytes(await file.arrayBuffer());
    return { buf, offset: 0, total: buf.duration, lifted: false };
  };
  AK.decode = async file => decodeBytes(await file.arrayBuffer());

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

  // ---- resampling of plain samples (windowed sinc); speed > 1 plays faster (and higher) ----
  const PHASES = 512;
  function plan(n, fromRate, toRate, speed) {
    const ratio = fromRate * (speed || 1) / toRate;
    const cutoff = Math.min(1, 1 / ratio) * 0.92, span = Math.ceil(8 / cutoff), taps = 2 * span;
    const table = new Float32Array((PHASES + 1) * taps);
    for (let ph = 0; ph <= PHASES; ph++) {
      const fr = ph / PHASES; let sum = 0;
      for (let j = 0; j < taps; j++) {
        const d = j - span + 1 - fr, x = d * cutoff, w = (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos(Math.PI * d / span));
        table[ph * taps + j] = w; sum += w;
      }
      for (let j = 0; j < taps; j++) table[ph * taps + j] /= sum;
    }
    return { ratio, span, taps, table, out: new Float32Array(Math.floor(n / ratio)) };
  }
  function fill(mono, P, i0, i1) {
    const { ratio, span, taps, table, out } = P, n = mono.length;
    for (let i = i0; i < i1; i++) {
      const x = i * ratio, c = Math.floor(x), row = Math.round((x - c) * PHASES) * taps, k0 = c - span + 1;
      let acc = 0;
      if (k0 >= 0 && k0 + taps <= n) for (let j = 0; j < taps; j++) acc += mono[k0 + j] * table[row + j];
      else for (let j = 0; j < taps; j++) { const k = k0 + j; if (k >= 0 && k < n) acc += mono[k] * table[row + j]; }
      out[i] = acc;
    }
  }
  AK.resample = function (mono, fromRate, toRate, speed) {
    if (Math.abs(fromRate * (speed || 1) / toRate - 1) < 1e-9) return mono;
    const P = plan(mono.length, fromRate, toRate, speed); fill(mono, P, 0, P.out.length); return P.out;
  };
  // the same in slices, so the page stays alive while a long recording is converted
  AK.resampleAsync = async function (mono, fromRate, toRate, speed) {
    if (Math.abs(fromRate * (speed || 1) / toRate - 1) < 1e-9) return mono;
    const P = plan(mono.length, fromRate, toRate, speed), step = 400000;
    for (let i = 0; i < P.out.length; i += step) { fill(mono, P, i, Math.min(P.out.length, i + step)); await new Promise(r => setTimeout(r, 0)); }
    return P.out;
  };
  // fallback for browsers that refuse the offline context
  function manual(buf, s0, s1, rate, speed) {
    rate = rate || TARGET;
    const sr = buf.sampleRate, n0 = Math.floor(s0 * sr), n1 = Math.min(buf.length, Math.ceil(s1 * sr));
    const mono = new Float32Array(Math.max(0, n1 - n0)), nch = buf.numberOfChannels;
    for (let c = 0; c < nch; c++) { const d = buf.getChannelData(c); for (let i = n0; i < n1; i++) mono[i - n0] += d[i] / nch; }
    return AK.resample(mono, sr, rate, speed || 1);
  }
  AK._manual = manual;
  AK.TARGET = TARGET;
  root.AudioKit = AK;
})(typeof globalThis !== 'undefined' ? globalThis : this);
