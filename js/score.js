/* ScoreKit: turns a list of played notes into piano notation (ABC text).
   Pure functions, no DOM. Positions are counted in 16th notes. */
(function (root) {
  'use strict';
  const SK = {};

  // ---------- pitch spelling ----------
  const LOF = 'FCGDAEB';
  const mod = (a, n) => ((a % n) + n) % n;

  function spell(midi, fifths, minor) {
    const base = (mod(midi, 12) * 7) % 12;          // place on the line of fifths, C = 0
    const center = fifths + (minor ? 3.5 : 2);
    let best = 0, bestD = 1e9;
    for (let n = -2; n <= 2; n++) {
      const i = base + 12 * n, d = Math.abs(i - center);
      if (d < bestD - 1e-9 || (Math.abs(d - bestD) < 1e-9 && fifths >= 0)) { best = i; bestD = d; }
    }
    const acc = Math.floor((best + 1) / 7);
    return { letter: LOF[mod(best + 1, 7)], acc, octave: Math.floor((midi - acc) / 12) - 1 };
  }

  function keyAcc(letter, fifths) {
    const idx = LOF.indexOf(letter);
    if (fifths > 0) return idx < fifths ? 1 : 0;
    if (fifths < 0) return 6 - idx < -fifths ? -1 : 0;
    return 0;
  }

  function abcPitch(sp, accState, fifths) {
    const k = sp.letter + sp.octave;
    const cur = accState.has(k) ? accState.get(k) : keyAcc(sp.letter, fifths);
    let s = '';
    if (cur !== sp.acc) {
      s = sp.acc === 0 ? '=' : sp.acc > 0 ? '^'.repeat(sp.acc) : '_'.repeat(-sp.acc);
      accState.set(k, sp.acc);
    }
    return s + (sp.octave >= 5 ? sp.letter.toLowerCase() + "'".repeat(sp.octave - 5)
                               : sp.letter + ','.repeat(4 - sp.octave));
  }

  function keyName(fifths, minor) {
    const i = fifths + (minor ? 3 : 0), acc = Math.floor((i + 1) / 7);
    return LOF[mod(i + 1, 7)] + (acc > 0 ? '#' : acc < 0 ? 'b' : '') + (minor ? 'm' : '');
  }
  const JA = { C: 'ハ', D: 'ニ', E: 'ホ', F: 'ヘ', G: 'ト', A: 'イ', B: 'ロ' };
  function keyNameJa(fifths, minor) {
    const i = fifths + (minor ? 3 : 0), acc = Math.floor((i + 1) / 7);
    return (acc > 0 ? '嬰' : acc < 0 ? '変' : '') + JA[LOF[mod(i + 1, 7)]] + (minor ? '短調' : '長調');
  }

  // ---------- key finding (Krumhansl profiles) ----------
  const KK_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
  const KK_MIN = [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
  const PC_FIFTHS = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];
  function corr(a, b) {
    const n = a.length; let ma = 0, mb = 0;
    for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
    ma /= n; mb /= n;
    let sab = 0, saa = 0, sbb = 0;
    for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; }
    return sab / (Math.sqrt(saa * sbb) || 1);
  }
  function estimateKey(weighted) {             // [{midi, w}]
    const h = new Array(12).fill(0);
    for (const n of weighted) h[mod(n.midi, 12)] += n.w;
    let best = { fifths: 0, minor: false }, bestC = -2;
    for (let t = 0; t < 12; t++) {
      const rot = h.map((_, i) => h[(i + t) % 12]);
      const cM = corr(rot, KK_MAJ), cm = corr(rot, KK_MIN);
      if (cM > bestC) { bestC = cM; best = { fifths: PC_FIFTHS[t], minor: false }; }
      if (cm > bestC) { bestC = cm; best = { fifths: PC_FIFTHS[(t + 3) % 12], minor: true }; }
    }
    return best;
  }

  // ---------- tempo: find the grid the onsets sit on ----------
  function clusterOnsets(notes, tol) {
    const s = notes.slice().sort((a, b) => a.start - b.start);
    const out = []; let cur = null;
    for (const n of s) {
      if (!cur || n.start - cur.t0 > tol) { cur = { t0: n.start, st: 0, w: 0 }; out.push(cur); }
      const w = Math.min(1, n.amp == null ? 0.6 : n.amp);
      cur.st += n.start * w; cur.w += w;
    }
    for (const c of out) c.t = c.st / c.w;
    return out;
  }

  // mean resultant length of onset phases on a grid of period g, averaged over sliding windows
  function gridFit(cl, wins, g) {
    const k = 2 * Math.PI / g;
    let num = 0, den = 0;
    for (const [a, b] of wins) {
      let c = 0, s = 0, w = 0;
      for (let i = a; i < b; i++) { const ph = cl[i].t * k; c += cl[i].w * Math.cos(ph); s += cl[i].w * Math.sin(ph); w += cl[i].w; }
      num += Math.hypot(c, s); den += w;
    }
    return den ? num / den : 0;
  }

  function estimateTatum(cl) {
    if (cl.length < 6) return 0.125;
    const WIN = 10, HOPW = 5, wins = [];
    const t0 = cl[0].t, t1 = cl[cl.length - 1].t;
    let a = 0;
    for (let ws = t0; ; ws += HOPW) {
      while (a < cl.length && cl[a].t < ws) a++;
      let b = a; while (b < cl.length && cl[b].t < ws + WIN) b++;
      if (b - a >= 4) wins.push([a, b]);
      if (ws + WIN >= t1) break;
    }
    if (!wins.length) wins.push([0, cl.length]);
    // coarse scan, keep the best few local peaks
    const gsr = [], sc = [];
    for (let g = 0.085; g <= 1.0; g *= 1.004) { gsr.push(g); sc.push(gridFit(cl, wins, g)); }
    const peaks = [];
    for (let i = 1; i < sc.length - 1; i++) if (sc[i] >= sc[i - 1] && sc[i] > sc[i + 1]) peaks.push(i);
    peaks.sort((x, y) => sc[y] - sc[x]);
    const cands = [];
    const add = g => { if (g >= 0.085 && g <= 1.0 && !cands.some(c => Math.abs(c / g - 1) < 0.02)) cands.push(g); };
    for (const i of peaks.slice(0, 4)) { const g = gsr[i]; add(g); add(g * 2); add(g / 2); add(g * 1.5); add(g / 1.5); }
    if (!cands.length) return 0.125;
    // judge each candidate by how well a grid that is allowed to drift follows the onsets;
    // when two fit equally well, the coarser one wins
    let best = cands[0], bestV = -1e9;
    for (const c of cands) {
      const tr = trackGrid(cl, c), v = tr.fit * Math.pow(tr.g, 0.06);
      if (v > bestV) { bestV = v; best = tr.g; }
    }
    return best;
  }

  // follow the grid through the piece, letting the period drift slowly (rubato, imprecise first guess)
  function trackGrid(cl, g0) {
    const anchors = [{ t: cl[0].t, p: 0 }];
    let g = g0, tRef = cl[0].t, pRef = 0;
    const gs = []; let fc = 0, fw = 0;
    for (let i = 1; i < cl.length; i++) {
      const dp = (cl[i].t - tRef) / g, q = Math.round(dp), err = dp - q;
      fc += cl[i].w * Math.cos(2 * Math.PI * err); fw += cl[i].w;
      if (q <= 0) continue;
      if (Math.abs(err) > Math.min(0.45, 0.3 + 0.01 * q)) continue;   // off the grid: not an anchor
      tRef += (q + 0.6 * err) * g;
      pRef += q;
      g = Math.max(g0 * 0.75, Math.min(g0 * 1.33, g * (1 + 0.3 * err / q)));
      anchors.push({ t: tRef, p: pRef }); gs.push(g);
    }
    gs.sort((x, y) => x - y);
    return { anchors, g: gs.length ? gs[gs.length >> 1] : g0, gEnd: g, fit: fw ? fc / fw : 0 };
  }

  function timeToPos(tr, t) {
    const A = tr.anchors;
    if (t <= A[0].t) return A[0].p + (t - A[0].t) / tr.g;
    const last = A[A.length - 1];
    if (t >= last.t) return last.p + (t - last.t) / tr.gEnd;
    let lo = 0, hi = A.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (A[m].t <= t) lo = m; else hi = m; }
    return A[lo].p + (t - A[lo].t) * (A[hi].p - A[lo].p) / (A[hi].t - A[lo].t);
  }

  // ---------- metre ----------
  const METERS = {
    '4/4': { bar: 16, beat: 4 }, '3/4': { bar: 12, beat: 4 }, '2/4': { bar: 8, beat: 4 },
    '6/8': { bar: 12, beat: 6, compound: true }, '3/8': { bar: 6, beat: 6, compound: true },
    '9/8': { bar: 18, beat: 6, compound: true }, '12/8': { bar: 24, beat: 6, compound: true },
  };
  SK.METERS = METERS;

  function accentSums(q, bar) {
    const sums = new Array(bar).fill(0); let total = 0;
    for (const n of q) {
      const w = (0.3 + n.amp) * (n.midi < 55 ? 1.5 : 1) * (1 + Math.min(n.e - n.p, 8) / 8);
      sums[mod(n.p, bar)] += w; total += w;
    }
    return { sums, total: total || 1 };
  }
  function meterFit(q, M) {
    const { sums, total } = accentSums(q, M.bar);
    let best = -1, bestS = 0, s0 = 0;
    for (let s = 0; s < M.bar; s += (M.compound ? 2 : M.beat)) {
      let v = sums[mod(M.bar - s, M.bar)];
      if (M.bar === 16) v += 0.35 * sums[mod(M.bar - s + 8, M.bar)];
      if (s === 0) s0 = v;
      if (v > best) { best = v; bestS = s; }
    }
    return { shift: bestS, score: best / total, s0: s0 / total };
  }

  // ---------- durations ----------
  function splitDur(pos, len, M, isRest) {
    const out = []; let p = pos, r = len;
    while (r > 0) {
      const inBeat = p % M.beat; let L;
      if (M.compound) {
        if (inBeat === 0) {
          if (r >= 12 && p % 12 === 0 && p + 12 <= M.bar) L = 12;
          else if (r >= 6) L = 6;
          else L = r === 5 ? 4 : r;
        } else {
          const c = Math.min(r, M.beat - inBeat);
          if (inBeat % 2) L = c === 2 ? 2 : (c === 3 && inBeat === 3) ? 3 : 1;
          else L = inBeat === 2 ? (c >= 4 ? 4 : c === 3 ? 2 : c) : c;
        }
      } else if (inBeat === 0) {
        if (r >= 16 && p === 0 && M.bar >= 16) L = 16;
        else if (r === 12 && p === 0 && (!isRest || M.bar === 12)) L = 12;
        else if (r >= 8 && (p % 8 === 0 || (M.bar === 12 && p === 4))) L = 8;
        else if (r === 6 && !isRest && (M.bar !== 16 || p % 8 === 0)) L = 6;
        else if (r >= 4) L = 4;
        else L = (isRest && r === 3) ? 2 : r;
      } else {
        L = Math.min(r, 4 - inBeat);
      }
      out.push(L); p += L; r -= L;
    }
    return out;
  }
  SK._splitDur = splitDur;

  // one rhythmic line per staff: simultaneous notes become chords, gaps become rests
  function buildVoice(notes, startPos, endPos, o) {
    const byP = new Map();
    for (const n of notes) { if (!byP.has(n.p)) byP.set(n.p, []); byP.get(n.p).push(n); }
    const onsets = [...byP.keys()].sort((a, b) => a - b);
    const ev = []; let cursor = startPos;
    onsets.forEach((p, i) => {
      let ns = byP.get(p);
      if (ns.length > o.maxChord) ns = ns.slice().sort((a, b) => b.amp - a.amp).slice(0, o.maxChord);
      const gap = (i + 1 < onsets.length ? onsets[i + 1] : endPos) - p;
      const want = Math.max(o.res, ...ns.map(n => n.e - p));
      let d;
      if (want >= gap) d = gap;
      else {
        const rest = gap - want, hasNext = i + 1 < onsets.length;
        if (o.legato ? (rest < 4 && rest <= Math.max(o.res, want)) : rest < o.res) d = hasNext ? gap : want;
        else if (o.legato && want >= 0.45 * gap) d = Math.min(gap, Math.ceil((p + want) / o.M.bar) * o.M.bar - p);
        else d = want;
        if (d < gap) {                               // round a ragged end up to the beat when it is close
          const toBeat = mod(o.M.beat - mod(p + d, o.M.beat), o.M.beat);
          if (toBeat > 0 && toBeat <= 2 && d + toBeat <= gap) d += toBeat;
        }
      }
      if (p > cursor) ev.push({ p: cursor, d: p - cursor, rest: true });
      ev.push({ p, d, midis: [...new Set(ns.map(n => n.midi))].sort((a, b) => a - b) });
      cursor = p + d;
    });
    if (cursor < endPos) ev.push({ p: cursor, d: endPos - cursor, rest: true });
    return ev;
  }

  function emitVoice(ev, M, key, startPos) {
    const bars = []; let cur = [], acc = new Map(), barIdx = Math.floor(startPos / M.bar);
    const close = () => { bars.push(cur.join('').trim()); cur = []; acc = new Map(); };
    for (const e of ev) {
      let p = e.p, r = e.d;
      while (r > 0) {
        const bi = Math.floor(p / M.bar);
        while (bi > barIdx) { close(); barIdx++; }
        const inBar = p - bi * M.bar, seg = Math.min(r, M.bar - inBar);
        const parts = splitDur(inBar, seg, M, !!e.rest);
        let pp = inBar;
        parts.forEach((L, i) => {
          const more = r - seg > 0 || i < parts.length - 1;
          let tok;
          if (e.rest) tok = 'z' + (L > 1 ? L : '');
          else {
            const names = e.midis.map(m => abcPitch(spell(m, key.fifths, key.minor), acc, key.fifths));
            tok = (names.length > 1 ? '[' + names.join('') + ']' : names[0]) + (L > 1 ? L : '') + (more ? '-' : '');
          }
          cur.push((pp % M.beat === 0 ? ' ' : '') + tok);
          pp += L;
        });
        p += seg; r -= seg;
      }
    }
    close();
    return bars;
  }

  // Which hand? Follow two moving hand positions instead of cutting at a fixed key.
  function assignHands(q) {
    const sorted = q.map(n => n.midi).sort((a, b) => a - b);
    const pct = f => sorted[Math.min(sorted.length - 1, Math.floor(f * sorted.length))];
    if (pct(0.95) - pct(0.05) < 15) {                       // everything fits under one hand
      const staff = pct(0.5) >= 55 ? 0 : 1;
      for (const n of q) n.staff = staff;
      return;
    }
    let cL0 = pct(0.2), cR0 = pct(0.8);
    if (cR0 - cL0 < 12) { const m = (cR0 + cL0) / 2; cL0 = m - 6; cR0 = m + 6; }
    let cL = cL0, cR = cR0;
    const byP = new Map();
    for (const n of q) { if (!byP.has(n.p)) byP.set(n.p, []); byP.get(n.p).push(n); }
    for (const p of [...byP.keys()].sort((a, b) => a - b)) {
      const ns = byP.get(p).sort((a, b) => a.midi - b.midi);
      let bestK = 0, bestC = 1e9;
      for (let k = 0; k <= ns.length; k++) {                // ns[0..k) left hand, the rest right hand
        let c = 0;
        for (let i = 0; i < ns.length; i++) c += Math.abs(ns[i].midi - (i < k ? (cL + cL0) / 2 : (cR + cR0) / 2));
        if (k > 1 && ns[k - 1].midi - ns[0].midi > 16) c += 24;
        if (ns.length - k > 1 && ns[ns.length - 1].midi - ns[k].midi > 16) c += 24;
        if (c < bestC) { bestC = c; bestK = k; }
      }
      let sl = 0, sr = 0;
      ns.forEach((n, i) => { n.staff = i < bestK ? 1 : 0; if (i < bestK) sl += n.midi; else sr += n.midi; });
      if (bestK) cL += 0.25 * (sl / bestK - cL);
      if (ns.length - bestK) cR += 0.25 * (sr / (ns.length - bestK) - cR);
      cL += 0.03 * (cL0 - cL); cR += 0.03 * (cR0 - cR);
      if (cR - cL < 7) { const m = (cR + cL) / 2; cL = m - 3.5; cR = m + 3.5; }
    }
  }

  function cleanText(s) { return String(s || '').replace(/[\r\n%]/g, ' ').trim(); }

  // ---------- main entry ----------
  // notes: [{start, dur, midi, amp}] in seconds, or with opts.metric [{pos, end, midi, amp, track}] in 16ths
  SK.buildScore = function (notes, opts) {
    const o = Object.assign({
      title: '', composer: '', bpm: null, meter: 'auto', key: 'auto', res: 'auto', pickup: 'auto',
      split: 'auto', legato: true, maxChord: 5, minDur: 0.05, metric: false, quarterDur: 0.5,
      fileMeter: null, fileKey: null, rhTrack: null, barsPerLine: 4, tail: 0,
    }, opts || {});
    const src = notes.filter(n => n.midi >= 21 && n.midi <= 108 && (o.metric || n.dur >= o.minDur));
    if (!src.length) return null;

    let quarterDur = o.quarterDur, fl;
    const compoundAsked = METERS[o.meter] && METERS[o.meter].compound;
    if (o.metric) {
      fl = src.map(n => ({ p: n.pos, e: n.end, n }));
    } else {
      const cl = clusterOnsets(src, 0.04);
      let tau, u = 1;
      if (o.bpm) tau = 15 / o.bpm;
      else {
        tau = estimateTatum(cl);
        const target = compoundAsked ? 105 : 100;      // quarter notes per minute we lean towards
        let bestD = 1e9;
        for (const cand of [1, 2, 4]) {
          const bpm = 15 * cand / tau, d = Math.abs(Math.log(bpm / target));
          if (bpm >= 50 && bpm <= 190 && d < bestD) { bestD = d; u = cand; }
        }
      }
      const tr = trackGrid(cl, tau);
      quarterDur = tr.g * 4 / u;
      fl = src.map(n => ({ p: timeToPos(tr, n.start) * u, e: timeToPos(tr, n.start + Math.max(0.04, n.dur - o.tail)) * u, n }));
    }

    let res = o.res;
    if (res === 'auto') {
      let odd = 0, tot = 0;
      for (const x of fl) { const r = Math.round(x.p); if (Math.abs(x.p - r) < 0.3) { tot++; if (mod(r, 2)) odd++; } }
      res = tot && odd / tot >= 0.06 ? 1 : 2;
    }

    // quantize, merging duplicates
    const seen = new Map();
    for (const x of fl) {
      const p = Math.round(x.p / res) * res; let e = Math.round(x.e / res) * res;
      if (e <= p) e = p + res;
      const k = p + ':' + x.n.midi, prev = seen.get(k);
      const amp = x.n.amp == null ? 0.6 : x.n.amp;
      if (prev) { prev.e = Math.max(prev.e, e); prev.amp = Math.max(prev.amp, amp); }
      else seen.set(k, { p, e, midi: x.n.midi, amp, track: x.n.track });
    }
    let q = [...seen.values()];
    const p0 = Math.min(...q.map(n => n.p));

    let meter = o.meter;
    if (meter === 'auto') {
      if (o.fileMeter && METERS[o.fileMeter]) meter = o.fileMeter;
      else {
        const rel = q.map(n => ({ p: n.p - p0, e: n.e - p0, midi: n.midi, amp: n.amp }));
        const f4 = meterFit(rel, METERS['4/4']), f3 = meterFit(rel, METERS['3/4']);
        meter = f3.score / (1 / 3) > 1.1 * f4.score / (1.35 / 4) ? '3/4' : '4/4';
      }
    }
    const M = METERS[meter];

    let shift;
    if (o.metric) shift = -Math.floor(p0 / M.bar) * M.bar;
    else if (o.pickup === 'auto') {
      const f = meterFit(q.map(n => ({ p: n.p - p0, e: n.e - p0, midi: n.midi, amp: n.amp })), M);
      shift = (f.score > 1.15 * f.s0 ? f.shift : 0) - p0;
    } else shift = mod(M.bar - o.pickup, M.bar) - p0;
    for (const n of q) { n.p += shift; n.e += shift; }
    const startPos = p0 + shift;
    const endPos = Math.ceil(Math.max(...q.map(n => n.e)) / M.bar) * M.bar;

    if (o.metric && o.rhTrack != null) for (const n of q) n.staff = n.track === o.rhTrack ? 0 : 1;
    else if (o.split === 'auto') assignHands(q);
    else for (const n of q) n.staff = n.midi >= o.split ? 0 : 1;

    const key = o.key !== 'auto' ? o.key : (o.fileKey || estimateKey(q.map(n => ({ midi: n.midi, w: Math.min(n.e - n.p, 8) }))));
    const vo = { res, legato: o.legato, maxChord: o.maxChord, M };
    const bars = [0, 1].map(s => emitVoice(buildVoice(q.filter(n => n.staff === s), startPos, endPos, vo), M, key, startPos));
    const nBars = bars[0].length;

    const bpm = Math.round(60 / quarterDur);
    const lines = ['X:1'];
    lines.push('T:' + (cleanText(o.title) || '無題'));
    if (cleanText(o.composer)) lines.push('C:' + cleanText(o.composer));
    lines.push('M:' + meter, 'L:1/16');
    lines.push(M.compound ? 'Q:3/8=' + Math.round(bpm * 2 / 3) : 'Q:1/4=' + bpm);
    lines.push('%%score {1 | 2}', 'V:1 clef=treble', 'V:2 clef=bass', 'K:' + keyName(key.fifths, key.minor));
    for (let b = 0; b < nBars; b += o.barsPerLine) {
      for (const s of [0, 1]) {
        const chunk = bars[s].slice(b, b + o.barsPerLine).map(x => x || 'z' + M.bar);
        const last = b + o.barsPerLine >= nBars;
        lines.push('[V:' + (s + 1) + '] ' + chunk.join(' | ') + (last ? ' |]' : ' |'));
      }
    }
    return {
      abc: lines.join('\n') + '\n',
      notes: q,
      info: { bpm, quarterDur, meter, key, res, pickup: mod(M.bar - startPos, M.bar), split: o.split, bars: nBars,
              count: q.length, startPos, endPos },
    };
  };

  // ---------- Standard MIDI File reader ----------
  SK.parseMidi = function (buffer) {
    const d = new DataView(buffer), u8 = new Uint8Array(buffer);
    let i = 0;
    const str = n => { let s = ''; for (let k = 0; k < n; k++) s += String.fromCharCode(u8[i + k]); i += n; return s; };
    const u32 = () => { const v = d.getUint32(i); i += 4; return v; };
    const u16 = () => { const v = d.getUint16(i); i += 2; return v; };
    if (str(4) !== 'MThd') throw new Error('MIDIファイルではありません');
    const hl = u32(); u16(); const ntr = u16(); let div = u16(); i = 8 + hl;
    if (div & 0x8000) div = 480;
    const tempos = [], all = []; let timeSig = null, keySig = null; const trackIds = [];
    for (let t = 0; t < ntr && i < u8.length - 8; t++) {
      const id = str(4), len = u32(), end = i + len;
      if (id !== 'MTrk') { i = end; continue; }
      let tick = 0, status = 0; const open = new Map(); let count = 0;
      const vlq = () => { let v = 0, b; do { b = u8[i++]; v = (v << 7) | (b & 0x7f); } while (b & 0x80 && i < end); return v; };
      while (i < end) {
        tick += vlq();
        let b = u8[i];
        if (b & 0x80) { status = b; i++; } // else running status
        if (status === 0xff) {
          const type = u8[i++], l = vlq();
          if (type === 0x51 && l === 3) tempos.push({ tick, us: (u8[i] << 16) | (u8[i + 1] << 8) | u8[i + 2] });
          else if (type === 0x58 && l >= 2 && !timeSig) timeSig = u8[i] + '/' + (1 << u8[i + 1]);
          else if (type === 0x59 && l >= 2 && !keySig) keySig = { fifths: d.getInt8(i), minor: u8[i + 1] === 1 };
          i += l;
        } else if (status === 0xf0 || status === 0xf7) { const l = vlq(); i += l; }
        else {
          const hi = status & 0xf0, ch = status & 0x0f;
          const a = u8[i++]; let v = 0;
          if (hi !== 0xc0 && hi !== 0xd0) v = u8[i++];
          if (ch === 9) continue;
          const k = ch * 128 + a;
          if (hi === 0x90 && v > 0) {
            if (open.has(k)) { const n = open.get(k); n.endTick = tick; }
            const n = { tick, endTick: null, midi: a, amp: v / 127, track: t };
            open.set(k, n); all.push(n); count++;
          } else if (hi === 0x80 || (hi === 0x90 && v === 0)) {
            const n = open.get(k); if (n) { n.endTick = tick; open.delete(k); }
          }
        }
      }
      for (const n of open.values()) n.endTick = tick;
      if (count) trackIds.push(t);
      i = end;
    }
    if (!all.length) throw new Error('音符が見つかりません');
    tempos.sort((a, b) => a.tick - b.tick);
    if (!tempos.length || tempos[0].tick > 0) tempos.unshift({ tick: 0, us: 500000 });
    let acc = 0;
    tempos.forEach((tp, k) => { if (k) acc += (tp.tick - tempos[k - 1].tick) / div * tempos[k - 1].us / 1e6; tp.sec = acc; });
    const toSec = tick => { let k = tempos.length - 1; while (k > 0 && tempos[k].tick > tick) k--; return tempos[k].sec + (tick - tempos[k].tick) / div * tempos[k].us / 1e6; };
    const notes = all.filter(n => n.endTick > n.tick).map(n => ({
      pos: n.tick / div * 4, end: n.endTick / div * 4, start: toSec(n.tick), dur: toSec(n.endTick) - toSec(n.tick),
      midi: n.midi, amp: n.amp, track: n.track,
    }));
    if (timeSig === '2/2') timeSig = '4/4';
    // two note-bearing tracks: the one that sits higher is the right hand
    let rhTrack = null;
    if (trackIds.length === 2) {
      const mean = t => { const ns = notes.filter(n => n.track === t); return ns.reduce((s, n) => s + n.midi, 0) / (ns.length || 1); };
      rhTrack = mean(trackIds[0]) >= mean(trackIds[1]) ? trackIds[0] : trackIds[1];
    }
    return { notes, quarterDur: tempos[0].us / 1e6, fileMeter: METERS[timeSig] ? timeSig : null, fileKey: keySig, rhTrack, tracks: trackIds.length };
  };

  // ---------- display helpers ----------
  // split off the title and composer so the page can typeset them itself
  SK.splitHead = function (abc) {
    const lines = String(abc).split('\n'), body = []; let title = '', composer = '', inHead = true;
    for (const l of lines) {
      if (inHead && /^T:/.test(l)) { if (!title) title = l.slice(2).trim(); continue; }
      if (inHead && /^C:/.test(l)) { if (!composer) composer = l.slice(2).trim(); continue; }
      if (/^K:/.test(l)) inHead = false;
      body.push(l);
    }
    return { title, composer, body: body.join('\n') };
  };

  // write the solfège name (ドレミ) under every note; tied continuations are left bare
  const SOLFA = { C: 'ド', D: 'レ', E: 'ミ', F: 'ファ', G: 'ソ', A: 'ラ', B: 'シ' };
  const NOTE_RE = /^(\^{1,2}|_{1,2}|=)?([A-Ga-g])([,']*)([0-9/]*)/;
  const height = (L, marks) => 'CDEFGAB'.indexOf(L.toUpperCase()) + 7 * ((L >= 'a' ? 1 : 0) + (marks.split("'").length - 1) - (marks.split(',').length - 1));
  SK.withNoteNames = function (abc) {
    const out = []; let inHead = true, voice = '';
    const tied = {};
    for (const line of String(abc).split('\n')) {
      if (inHead) {
        if (/^K:/.test(line)) { inHead = false; out.push('%%annotationfont Helvetica 11'); }
        out.push(line); continue;
      }
      if (/^V:/.test(line)) { voice = line.slice(2).trim().split(/\s+/)[0]; out.push(line); continue; }
      if (/^(%|[A-Za-z]:)/.test(line) || !line.trim()) { out.push(line); continue; }
      let o = '', i = 0; const s = line;
      while (i < s.length) {
        const c = s[i];
        if (c === '%') { o += s.slice(i); break; }
        if (c === '"' || c === '!' || c === '{') {
          const close = c === '{' ? '}' : c, j = s.indexOf(close, i + 1);
          if (j > 0 && (c !== '!' || j - i < 40)) { o += s.slice(i, j + 1); i = j + 1; continue; }
          o += c; i++; continue;
        }
        if (c === '[') {
          const f = /^\[[A-Za-z]:[^\]]*\]/.exec(s.slice(i));
          if (f) { const v = /^\[V:\s*([^\s\]]+)/.exec(f[0]); if (v) voice = v[1]; o += f[0]; i += f[0].length; continue; }
          const j = s.indexOf(']', i + 1), nx = s[i + 1] || '';
          if (j > 0 && /[\^_=A-Ga-g"!]/.test(nx)) {
            const ns = [];
            s.slice(i + 1, j).replace(/"[^"]*"/g, '').replace(/(\^{1,2}|_{1,2}|=)?([A-Ga-g])([,']*)/g, (all, acc, L, mk) => { ns.push({ L: L.toUpperCase(), h: height(L, mk) }); return all; });
            if (ns.length && !tied[voice]) o += ns.sort((a, b) => b.h - a.h).map(n => '"_' + SOLFA[n.L] + '"').join('');
            o += s.slice(i, j + 1); i = j + 1;
            const d = /^[0-9/]*/.exec(s.slice(i))[0]; o += d; i += d.length;
            if (ns.length) tied[voice] = s[i] === '-';
            continue;
          }
          o += c; i++; continue;
        }
        const m = NOTE_RE.exec(s.slice(i));
        if (m) {
          if (!tied[voice]) o += '"_' + SOLFA[m[2].toUpperCase()] + '"';
          o += m[0]; i += m[0].length; tied[voice] = s[i] === '-';
          continue;
        }
        o += c; i++;
      }
      out.push(o);
    }
    return out.join('\n');
  };

  SK._abcPitch = abcPitch; SK._keyAcc = keyAcc;
  SK.spell = spell; SK.keyName = keyName; SK.keyNameJa = keyNameJa; SK.estimateKey = estimateKey;
  SK._estimateTatum = estimateTatum; SK._clusterOnsets = clusterOnsets;

  root.ScoreKit = SK;
  if (typeof module !== 'undefined' && module.exports) module.exports = SK;
})(typeof globalThis !== 'undefined' ? globalThis : this);
