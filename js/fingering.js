/* Fingering: suggests piano finger numbers (1 = thumb … 5 = little finger) and writes them into ABC text for display.
   The choice is made by weighing how comfortable each move between fingers is, after the model of
   Parncutt, Sloboda, Clarke, Raekallio and Desain (1997), simplified and extended to chords. */
(function (root) {
  'use strict';
  const F = {};

  // Distance in semitones from the lower-numbered finger to the higher-numbered one (right hand; negative = crossed):
  // [smallest possible, smallest comfortable, smallest relaxed, largest relaxed, largest comfortable, largest possible]
  const SPAN = {
    12: [-5, -3, 1, 5, 8, 10], 13: [-4, -2, 3, 7, 10, 12], 14: [-3, -1, 5, 9, 12, 14], 15: [-1, 1, 7, 10, 13, 15],
    23: [1, 1, 1, 2, 3, 5], 24: [1, 1, 3, 4, 5, 7], 25: [2, 2, 5, 6, 8, 10],
    34: [1, 1, 1, 2, 2, 4], 35: [1, 1, 3, 4, 5, 7], 45: [1, 1, 1, 2, 3, 5],
  };
  const isBlack = p => [1, 3, 6, 8, 10].indexOf(((p % 12) + 12) % 12) >= 0;
  const OWN = [0, 0, 0, 0, 0.3, 0.2];                   // the weaker fingers cost a little each time they are used
  // where the hand is, judged from one finger on one key (roughly two semitones between neighbouring fingers)
  const place = (p, f) => p - 2.2 * (f - 1);
  const travel = (p1, f1, p2, f2) => Math.min(5, 2.5 + 0.15 * Math.abs(place(p2, f2) - place(p1, f1)));   // moving the whole hand costs more than any finger inside a position

  // Cost of going from finger f1 on pitch p1 to finger f2 on pitch p2. Pitches are in right-hand order (the left
  // hand is mirrored before it gets here); b1/b2 say whether the keys are black. `loose`: the hand has time to move.
  function step(p1, f1, b1, p2, f2, b2, loose) {
    const d = p2 - p1;
    if (f1 === f2) return d === 0 ? 0 : loose ? travel(p1, f1, p2, f2) : 14;
    const lo = Math.min(f1, f2), hi = Math.max(f1, f2), span = f2 > f1 ? d : -d, S = SPAN[lo * 10 + hi];
    if (span < S[0] || span > S[5]) return loose ? travel(p1, f1, p2, f2) : 5 + 0.5 * (span < S[0] ? S[0] - span : span - S[5]);   // out of reach: the hand jumps
    let c = 0;
    if (lo === 1 && span < 0) {
      // the thumb passes under a finger, or a finger crosses over the thumb: easiest next to the middle finger, and
      // easier still when that finger stands on a black key
      const thumbBlack = f1 === 1 ? b1 : b2, otherBlack = f1 === 1 ? b2 : b1;
      c = 3.5 + (-span - 1) + (hi === 3 ? 0 : hi === 2 ? 1 : hi === 4 ? 0.6 : 3) + (thumbBlack && !otherBlack ? 2 : 0) - (otherBlack && !thumbBlack ? 0.8 : 0);
    } else {
      if (span < S[1]) c += 2 * (S[1] - span); else if (span > S[4]) c += 2 * (span - S[4]);
      const k = lo === 1 ? 1 : 2;
      if (span < S[2]) c += k * (S[2] - span); else if (span > S[3]) c += k * (span - S[3]);
    }
    if (loose) c = Math.min(c, travel(p1, f1, p2, f2));    // with time to move, an awkward reach turns into a shift of the hand
    // lightly prefer one finger per step: a second takes the neighbouring finger, a third skips one, and so on
    const ad = Math.abs(d), want = ad === 0 ? 0 : ad <= 2 ? 1 : ad <= 4 ? 2 : ad <= 6 ? 3 : 4;
    if (!(lo === 1 && span < 0)) c += 0.3 * Math.abs((f2 - f1) - Math.sign(d) * want);
    if (d === 0) c += 1;                                  // changing fingers on a repeated key
    if (lo === 3 && hi === 4) c += 0.5 + ((f1 === 3 ? b2 && !b1 : b1 && !b2) ? 0.5 : 0);
    if (f2 === 1 && b2) c += 1 + (b1 ? 0 : 2);            // thumb or little finger on a black key next to a white one
    if (f1 === 1 && b1 && !b2) c += 2;
    if (f2 === 5 && b2 && !b1) c += 2;
    if (f1 === 5 && b1 && !b2) c += 2;
    return c;
  }

  // every way of putting k different fingers on k keys, lowest key first (right-hand order)
  const SHAPES = [[], [], [], [], [], []];
  (function make(start, cur) { if (cur.length) SHAPES[cur.length].push(cur.slice()); for (let f = start; f <= 5; f++) { cur.push(f); make(f + 1, cur); cur.pop(); } })(1, []);

  // how well a chord lies under the given fingers (Infinity: cannot be played like this)
  function chordCost(ps, fs, bs) {
    let c = 0;
    for (let i = 0; i < fs.length; i++) {
      c += OWN[fs[i]];
      if (bs[i] && (fs[i] === 1 || fs[i] === 5)) c += 0.6;
      for (let j = i + 1; j < fs.length; j++) {
        const span = ps[j] - ps[i], S = SPAN[fs[i] * 10 + fs[j]];
        if (span < Math.max(1, S[0]) || span > S[5]) return Infinity;
        if (j > i + 1 && j - i < fs.length - 1) continue;                 // neighbours and the outer pair decide
        if (span < S[1]) c += 2 * (S[1] - span); else if (span > S[4]) c += 2 * (span - S[4]);
        const k = fs[i] === 1 ? 1 : 2;
        if (span < S[2]) c += k * (S[2] - span); else if (span > S[3]) c += k * (span - S[3]);
      }
    }
    if (fs.length >= 3 && (fs[0] !== 1 || fs[fs.length - 1] !== 5)) c += 0.8;   // full chords sit best between thumb and little finger
    return c;
  }

  // groups: [{ t, dur, notes: [midi, low to high] }] for one hand, in order. hand: 'R' or 'L'.
  // Returns, for every group, the fingers of its notes (low to high), or null where no fingering is offered.
  F.plan = function (groups, hand) {
    const sgn = hand === 'L' ? -1 : 1, N = groups.length, out = new Array(N).fill(null);
    // in right-hand order: pitches ascending, so the left hand's notes are mirrored and reversed
    const G = groups.map(g => {
      const ns = g.notes.slice().sort((a, b) => a - b); if (sgn < 0) ns.reverse();
      return { t: g.t, end: g.t + g.dur, dur: g.dur, ps: ns.map(p => p * sgn), bs: ns.map(isBlack), k: ns.length };
    });
    let prev = null;                                        // { g, cands: [{ fs, cost, back }] }
    const layers = [];
    for (let i = 0; i < N; i++) {
      const g = G[i]; let cands = [];
      if (g.k >= 1 && g.k <= 5) for (const fs of SHAPES[g.k]) { const c = g.k === 1 ? OWN[fs[0]] : chordCost(g.ps, fs, g.bs); if (c < Infinity) cands.push({ fs, own: c, cost: c, back: -1 }); }
      if (!cands.length) { layers.push(null); prev = null; continue; }      // too wide or too many notes: start afresh after it
      if (prev) {
        const a = prev.g, loose = g.t - a.end > 0.06 || a.dur >= 0.25 - 1e-6;      // after a rest, or a note of a beat or more, the hand has time to move
        for (const c of cands) {
          let best = Infinity, back = -1;
          prev.cands.forEach((q, qi) => {
            let tr;
            if (a.k === 1 && g.k === 1) tr = step(a.ps[0], q.fs[0], a.bs[0], g.ps[0], c.fs[0], g.bs[0], loose);
            else {
              // chords are struck anew: what counts is how far the outer fingers travel, and that held keys keep their fingers
              const la = a.k - 1, lg = g.k - 1;
              const moved = Math.abs(place(g.ps[0], c.fs[0]) - place(a.ps[0], q.fs[0])) + Math.abs(place(g.ps[lg], c.fs[lg]) - place(a.ps[la], q.fs[la]));
              tr = Math.min(3, 0.06 * moved);
              for (let x = 0; x < a.k; x++) { const y = g.ps.indexOf(a.ps[x]); if (y >= 0 && c.fs[y] !== q.fs[x]) tr += 0.5; }
              // played one after the other without a break, a finger cannot be on two different keys in a row
              if (!loose) for (let x = 0; x < a.k; x++) { const y = c.fs.indexOf(q.fs[x]); if (y >= 0 && g.ps[y] !== a.ps[x]) tr += 1.2; }
            }
            const total = q.cost + tr;
            if (total < best - 1e-9) { best = total; back = qi; }
          });
          c.cost = c.own + best; c.back = back;
        }
      }
      layers.push(cands); prev = { g, cands };
    }
    // walk back through every unbroken stretch
    let i = N - 1;
    while (i >= 0) {
      if (!layers[i]) { i--; continue; }
      let ci = 0; layers[i].forEach((c, k) => { if (c.cost < layers[i][ci].cost) ci = k; });
      for (;;) {
        const c = layers[i][ci], fs = c.fs.slice(); if (sgn < 0) fs.reverse();
        // back to low-to-high order of the real pitches
        const order = groups[i].notes.map((p, k) => k).sort((a, b) => groups[i].notes[a] - groups[i].notes[b]), res = new Array(fs.length);
        order.forEach((k, r) => { res[k] = fs[r]; });
        out[i] = res;
        if (c.back < 0) { i--; break; }
        ci = c.back; i--;
      }
    }
    return out;
  };

  // Which numbers a printed score would show: the start, every re-start after a rest, every change of hand position,
  // and a reminder when nothing has been shown for a while. Returns one flag per group.
  F.keyPoints = function (groups, fingers, hand, barLen) {
    const sgn = hand === 'L' ? -1 : 1, show = [], every = Math.max(1, (barLen || 1) * 2);
    let last = -1, lastShown = -Infinity;
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i], f = fingers[i]; let s = false;
      if (!f) { show.push(false); last = -1; continue; }
      if (last < 0) s = true;
      else {
        const a = groups[last], fa = fingers[last];
        if (g.t - (a.t + a.dur) >= 0.24) s = true;                                   // after a rest of a beat or so
        else if (g.notes.length > 1 || a.notes.length > 1) {
          s = !(g.notes.length === a.notes.length && f.every((x, k) => x === fa[k]) && g.notes.every((p, k) => p - g.notes[0] === a.notes[k] - a.notes[0]));
        } else {
          // within one hand position the next finger follows from the distance: a step takes the neighbouring finger, a third skips one …
          const d = (g.notes[0] - a.notes[0]) * sgn, df = f[0] - fa[0], ad = Math.abs(d);
          const want = ad === 0 ? 0 : ad <= 2 ? 1 : ad <= 4 ? 2 : ad <= 6 ? 3 : ad <= 8 ? 4 : 9;
          s = !(df === Math.sign(d) * want);
        }
        if (!s && g.t - lastShown >= every - 1e-6 && Math.abs(g.t / (barLen || 1) - Math.round(g.t / (barLen || 1))) < 1e-3) s = true;   // a reminder at a bar line
      }
      show.push(s); if (s) lastShown = g.t; last = i;
    }
    return show;
  };

  // where the note (or chord) itself begins inside the stretch of text the notation library reports for it
  function noteStart(abc, a, b) {
    let i = a;
    while (i < b) {
      const c = abc[i];
      if (c === '"' || c === '!' || c === '{') { const j = abc.indexOf(c === '{' ? '}' : c, i + 1); if (j < 0 || j >= b) return -1; i = j + 1; continue; }
      if (c === '[') { if (/^\[[A-Za-z]:/.test(abc.substr(i, 3))) { const j = abc.indexOf(']', i + 1); if (j < 0 || j >= b) return -1; i = j + 1; continue; } return i; }
      if (c === '(') { i++; while (i < b && /[0-9:]/.test(abc[i])) i++; continue; }
      if (/[\^_=A-Ga-g]/.test(c)) return i;
      i++;
    }
    return -1;
  }

  // Reads the score with the notation library and returns { groups, fingers, anchors } per hand.
  // mode: 'all' (a number on every note) or 'key' (only where a printed score would give one).
  const memo = { key: '', val: '' };
  F.annotate = function (abc, mode, ABCJS) {
    const key = mode + '\n' + abc;
    if (memo.key === key) return memo.val;
    let res = abc;
    try { res = annotate(abc, mode, ABCJS); } catch (e) { res = abc; }
    memo.key = key; memo.val = res;
    return res;
  };
  function annotate(abc, mode, ABCJS) {
    const tune = ABCJS.renderAbc('*', abc)[0];
    if (!tune || !tune.lines) return abc;
    // every written note: where it stands, which staff it is on, whether it already carries a finger number
    const at = new Map(); let staves = 0, bassOnly = false;
    for (const line of tune.lines) {
      if (!line.staff) continue;
      staves = Math.max(staves, line.staff.length);
      line.staff.forEach((st, si) => {
        if (line.staff.length === 1 && st.clef && /bass/.test(st.clef.type)) bassOnly = true;
        (st.voices || []).forEach(vo => vo.forEach(e => {
          if (e.el_type !== 'note' || !e.pitches || e.startChar == null) return;
          const has = (e.decoration || []).some(d => /^[0-5]$/.test(d));
          at.set(e.startChar, { staff: si, of: line.staff.length, end: e.endChar, has });
        }));
      });
    }
    if (!at.size) return abc;
    const audio = tune.setUpAudio();
    const barLen = (tune.getBarLength && tune.getBarLength()) || 1;
    // sounding notes of each hand, first time through only, gathered by the moment they start
    const hands = { R: new Map(), L: new Map() }, seen = new Set(), firstAt = new Map();
    const evs = [];
    (audio.tracks || []).forEach(tr => tr.forEach(e => { if (e.cmd === 'note' && e.startChar != null && at.has(e.startChar)) evs.push(e); }));
    evs.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    for (const e of evs) {
      const info = at.get(e.startChar);
      if (!firstAt.has(e.startChar)) firstAt.set(e.startChar, e.start);
      if (Math.abs(firstAt.get(e.startChar) - e.start) > 1e-4) continue;             // a repeat: already taken the first time
      const hand = info.of >= 2 ? (info.staff === 0 ? 'R' : info.staff === info.of - 1 ? 'L' : null) : (bassOnly ? 'L' : 'R');
      if (!hand) continue;
      const id = e.startChar + ':' + e.pitch; if (seen.has(id)) continue; seen.add(id);
      const tk = Math.round(e.start * 9600);
      let g = hands[hand].get(tk); if (!g) { g = { t: e.start, dur: e.duration, notes: [], from: [] }; hands[hand].set(tk, g); }
      g.notes.push(e.pitch); g.from.push(e.startChar); g.dur = Math.min(g.dur, e.duration);
    }
    const marks = new Map();                                                         // startChar -> [[pitch, finger], …]
    for (const hand of ['R', 'L']) {
      const groups = [...hands[hand].values()].sort((a, b) => a.t - b.t);
      if (!groups.length) continue;
      const fingers = F.plan(groups, hand);
      const show = mode === 'all' ? groups.map((g, i) => !!fingers[i]) : F.keyPoints(groups, fingers, hand, barLen);
      groups.forEach((g, i) => {
        if (!show[i] || !fingers[i]) return;
        g.notes.forEach((p, k) => { const sc = g.from[k]; if (at.get(sc).has) return; if (!marks.has(sc)) marks.set(sc, []); marks.get(sc).push([p, fingers[i][k]]); });
      });
    }
    if (!marks.size) return abc;
    // written in from the end of the text, so that the earlier positions stay valid
    const ins = [];
    marks.forEach((list, sc) => {
      const pos = noteStart(abc, sc, at.get(sc).end);
      if (pos < 0) return;
      list.sort((a, b) => a[0] - b[0]);                                              // lowest key first: the library stacks them upwards
      ins.push([pos, list.map(x => '!' + x[1] + '!').join('')]);
    });
    ins.sort((a, b) => b[0] - a[0]);
    let out = abc;
    for (const [pos, text] of ins) out = out.slice(0, pos) + text + out.slice(pos);
    return out;
  }

  F._step = step; F._chordCost = chordCost;
  root.Fingering = F;
  if (typeof module !== 'undefined' && module.exports) module.exports = F;
})(typeof globalThis !== 'undefined' ? globalThis : this);
