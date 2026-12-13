/* Arranger: turns a melody with chord symbols into a piano score at five difficulty levels.
   Level 1 melody only · 2 one bass note · 3 block chords · 4 bass and chord on the beats · 5 flowing broken chords + harmony in the right hand.
   Every level keeps one kind of accompaniment from the first bar to the last, and everything the left hand plays up to level 4 falls on a beat.
   Input melody is restricted ABC (single notes, rests, ties, tuplets, > <); output is ABC for two staves. */
(function (root) {
  'use strict';
  const SK = root.ScoreKit;
  const TPW = 1440;                       // ticks per whole note
  const LET = 'CDEFGAB', NAT = [0, 2, 4, 5, 7, 9, 11];
  const A = {};

  A.LEVELS = [
    { n: 1, name: 'メロディだけ', note: '右手だけで旋律を弾きます。' },
    { n: 2, name: '左手は1音', note: '左手は音を1つずつ、長くのばして弾きます。' },
    { n: 3, name: '左手は和音', note: '左手で和音（3つの音）を押さえます。' },
    { n: 4, name: '左手はズン・チャッ', note: '左手は拍ごとに、低い音と和音を交互に弾きます（3拍子はズン・チャッ・チャッ）。' },
    { n: 5, name: '分散和音とハモリ', note: '左手は8分音符の分散和音で流れ、右手にハモリの音が加わります。' },
  ];

  function parseKey(k) {
    const m = /^([A-G])([#b]?)(m?)$/.exec(k || 'C') || ['', 'C', '', ''];
    const pc = (NAT[LET.indexOf(m[1])] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0) + 12) % 12;
    let f = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5][m[3] ? (pc + 3) % 12 : pc];
    if (m[2] === 'b' && f > 0) f -= 12;
    if (m[2] === '#' && f < 0) f += 12;
    return { fifths: f, minor: !!m[3] };
  }
  function meterInfo(M) {
    const [n, d] = M.split('/').map(Number), bar = TPW * n / d;
    const compound = d === 8 && n % 3 === 0;
    const beat = compound ? TPW * 3 / 8 : TPW / 4;
    return { n, d, bar, beat, beats: Math.round(bar / beat), compound, triple: !compound && n % 3 === 0 };
  }
  const gcd = (a, b) => b ? gcd(b, a % b) : a;
  function durStr(t, L) {
    const g = gcd(t, L), n = t / g, d = L / g;
    return d === 1 ? (n === 1 ? '' : String(n)) : (n === 1 ? '/' + d : n + '/' + d);
  }
  const HOLD = [1440, 1080, 720, 540, 360, 270, 180, 90];
  function holdParts(t) { const out = []; while (t > 0) { const v = HOLD.find(x => x <= t); if (!v) break; out.push(v); t -= v; } return out; }

  // ---------- melody ----------
  const TOK = /\((\d)(?::(\d)?(?::(\d)?)?)?|([\^_=]*)([A-Ga-gz])([,']*)(\d*)(\/*)(\d*)(-?)|([<>])/g;
  function parseBar(text, L, key, carryTie) {
    const notes = []; const acc = new Map();
    let pos = 0, tupLeft = 0, tupF = 1, nextF = 1, m, tiedIn = carryTie;
    TOK.lastIndex = 0;
    while ((m = TOK.exec(text))) {
      if (m[1]) { const p = +m[1]; tupF = (m[2] ? +m[2] : (p === 3 ? 2 : p === 2 ? 3 : 2)) / p; tupLeft = m[3] ? +m[3] : p; continue; }
      if (m[11]) {
        const prev = notes[notes.length - 1];
        if (prev) { const k = m[11] === '>' ? 0.5 : -0.5; pos += prev.dur * k; prev.dur *= 1 + k; nextF = 1 - k; }
        continue;
      }
      let d = L * (m[7] ? +m[7] : 1);
      if (m[8]) d /= m[9] ? +m[9] : Math.pow(2, m[8].length);
      if (tupLeft > 0) { d *= tupF; tupLeft--; }
      d *= nextF; nextF = 1;
      const n = { start: pos, dur: d, idx: m.index, len: m[0].length, head: m[4] + m[5] + m[6], tail: m[7] + m[8] + m[9] + m[10], tie: !!m[10], tiedIn, midi: null };
      if (m[5] !== 'z') {
        const letter = m[5].toUpperCase(), li = LET.indexOf(letter);
        const oct = (m[5] >= 'a' ? 5 : 4) + (m[6].split("'").length - 1) - (m[6].split(',').length - 1);
        let a;
        if (m[4]) { a = m[4] === '=' ? 0 : m[4][0] === '^' ? m[4].length : -m[4].length; acc.set(letter + oct, a); }
        else a = acc.has(letter + oct) ? acc.get(letter + oct) : SK._keyAcc(letter, key.fifths);
        n.midi = 12 * (oct + 1) + NAT[li] + a; n.letter = letter; n.oct = oct;
        tiedIn = n.tie;
      } else tiedIn = false;
      notes.push(n); pos += d;
    }
    let min = 127; notes.forEach(n => { if (n.midi != null && n.midi < min) min = n.midi; });
    return { text, notes, len: Math.round(pos), min, acc, tieOut: tiedIn };
  }

  // ---------- a tidy melody ----------
  // The lead sheets the tunes come from are written the way singers' parts are: every eighth with its own flag, the
  // upbeat padded out to a full bar with rests, and now and then a note entered half a beat early and held over the
  // beat where the tune itself is plain. A piano score beams the notes of a beat together, begins with the upbeat
  // alone, and - for the tunes that are not syncopated by nature - puts such a note on the beat.
  const SWUNG = { pops: 1, dance: 1, classic: 1 };            // kinds of music whose off-beat notes belong to them
  const SWUNG_ID = ['whole-world', 'joshua', 'swing-low', 'down-by-the-riverside', 'let-us-break-bread', 'closer-walk', 'go-tell-it',
    'la-paloma', 'la-golondrina', 'frankie-and-johnny', 'core-ngrato', 'amapola', 'funiculi-funicula', 'wexford-carol'];
  A.straight = song => !SWUNG[song.g] && SWUNG_ID.indexOf(song.id) < 0;
  const plain = t => [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48].indexOf(t / 45) >= 0;      // a length one note can show (45 ticks = a thirty-second)
  function tidyBar(b, L, key, mi, carry, o) {
    if (/[(<>]/.test(b.text) || !b.notes.length) return b;      // triplets and broken rhythms stay as written
    const ns = b.notes.map(n => ({ head: n.head, dur: n.dur, start: n.start, tie: n.tie, rest: n.midi == null, tiedIn: n.tiedIn }));
    if (o.first) {                                              // the upbeat alone: whole beats of rest before it are dropped
      let lead = 0, k = 0; while (k < ns.length && ns[k].rest) { lead += ns[k].dur; k++; }
      const cut = Math.floor(lead / mi.beat + 1e-9) * mi.beat, keep = lead - cut;
      if (k > 0 && k < ns.length && cut > 0 && (keep === 0 || plain(keep))) {
        ns.splice(0, k); if (keep) ns.unshift({ head: 'z', dur: keep, rest: true });
        let pos = 0; ns.forEach(n => { n.start = pos; pos += n.dur; });
      }
    }
    const len = ns.reduce((a, n) => a + n.dur, 0), off = o.first && len < mi.bar ? (mi.bar - len) % mi.beat : 0;   // an upbeat is counted from the bar line it leads to
    if (o.straight && !mi.compound) for (let k = 1; k < ns.length; k++) {
      const n = ns[k], q = ns[k - 1], at = n.start + off;
      if (n.rest || n.tiedIn || at % mi.beat === 0) continue;
      const B = Math.ceil(at / mi.beat) * mi.beat, d = B - at;
      if (at + n.dur <= B + 1 || d > mi.beat / 2 || !plain(q.dur + d) || !plain(n.dur - d)) continue;
      q.dur += d; n.start += d; n.dur -= d;                     // the note before it fills the beat; this one begins on the next
    }
    const out = []; let prev = null;
    for (const n of ns) {
      const same = prev && Math.floor((prev.start + off) / mi.beat + 1e-9) === Math.floor((n.start + off) / mi.beat + 1e-9);
      const beam = same && !prev.rest && !n.rest && prev.dur < TPW / 4 && n.dur < TPW / 4;
      out.push((out.length && !beam ? ' ' : '') + n.head + durStr(n.dur, L) + (n.tie ? '-' : '')); prev = n;
    }
    const text = out.join('');
    return text === b.text ? b : parseBar(text, L, key, carry);
  }

  // ---------- chords ----------
  const QUAL = {
    '': [[4, 2], [7, 4]], m: [[3, 2], [7, 4]], 7: [[4, 2], [7, 4], [10, 6]], m7: [[3, 2], [7, 4], [10, 6]], maj7: [[4, 2], [7, 4], [11, 6]],
    dim: [[3, 2], [6, 4]], dim7: [[3, 2], [6, 4], [9, 6]], aug: [[4, 2], [8, 4]], sus4: [[5, 3], [7, 4]], 6: [[4, 2], [7, 4]], m6: [[3, 2], [7, 4]],
    m7b5: [[3, 2], [6, 4], [10, 6]],
  };
  const tone = (li, acc, semi, steps) => {
    const l = (li + steps) % 7, pc = (NAT[li] + acc + semi + 120) % 12;
    let a = pc - NAT[l]; if (a > 6) a -= 12; if (a < -6) a += 12;
    return { letter: LET[l], acc: a, pc };
  };
  const chordCache = {};
  function chordInfo(sym) {
    if (chordCache[sym]) return chordCache[sym];
    const m = /^([A-G])([#b]?)([^/]*)(?:\/([A-G])([#b]?))?$/.exec(sym);
    if (!m) return null;
    let q = m[3]; if (!QUAL[q]) q = /^m(?!aj)/.test(q) ? 'm' : '';
    const li = LET.indexOf(m[1]), acc = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
    const tones = [tone(li, acc, 0, 0)].concat(QUAL[q].map(([s, st]) => tone(li, acc, s, st)));
    const c = { tones, third: QUAL[q][0][0], fifth: QUAL[q][1][0] };
    c.triad = tones.length > 3 ? [tones[0], tones[1], tones[3]] : tones.slice(0, 3);     // sevenths drop the fifth
    c.bass = m[4] ? tone(LET.indexOf(m[4]), m[5] === '#' ? 1 : m[5] === 'b' ? -1 : 0, 0, 0) : tones[0];
    return (chordCache[sym] = c);
  }
  // put a spelled tone at a given MIDI pitch
  const at = (t, midi) => ({ letter: t.letter, acc: t.acc, octave: Math.round((midi - NAT[LET.indexOf(t.letter)] - t.acc) / 12) - 1, midi });
  const inRange = (t, lo) => { let m = lo + ((t.pc - lo) % 12 + 12) % 12; return m; };       // lowest pitch of this tone at or above lo

  // close-position triad under `top`, as near as possible to the previous hand position
  function voice(ci, top, center, floor) {
    let best = null, bc = 1e9;
    for (let r = 0; r < 3; r++) {
      const order = [ci.triad[r], ci.triad[(r + 1) % 3], ci.triad[(r + 2) % 3]];
      for (let a = inRange(order[0], floor); a <= 62; a += 12) {
        const b = inRange(order[1], a + 1), c = inRange(order[2], b + 1);
        if (c > top) continue;
        const cost = Math.abs((a + b + c) / 3 - center) + (c - a > 10 ? 2 : 0) + (r ? 1.2 : 0);   // root position wins a near tie
        if (cost < bc) { bc = cost; best = [at(order[0], a), at(order[1], b), at(order[2], c)]; }
      }
    }
    return best;
  }

  // ---------- left hand ----------
  function leftBar(bar, segs, lvl, mi, key, L, st) {
    const acc = new Map();
    const p = x => SK._abcPitch(x, acc, key.fifths);
    const out = []; let top = 0;
    const push = (pos, tok) => out.push((pos % mi.beat === 0 ? ' ' : '') + tok);
    const limit = Math.min(64, (bar.min < 127 ? bar.min : st.lastMin) - 3);
    if (bar.min < 127) st.lastMin = bar.min;
    const hold = (pos, len, tokOf) => { let q = pos; const parts = holdParts(len); parts.forEach((v, i) => { push(q, tokOf() + durStr(v, L) + (i < parts.length - 1 ? '-' : '')); q += v; }); };
    for (const sg of segs) {
      const ci = sg.chord && chordInfo(sg.chord);
      if (!ci) { let q = sg.start; holdParts(sg.len).forEach(v => { push(q, 'z' + durStr(v, L)); q += v; }); continue; }
      if (lvl === 2) {
        let b = inRange(ci.bass, 43); if (b > limit) b -= 12;
        const n = at(ci.bass, b); top = Math.max(top, b);
        hold(sg.start, sg.len, () => p(n));
        continue;
      }
      const v = (lvl === 4 && voice(ci, limit, st.center, 48)) || voice(ci, limit, st.center, 45) || voice(ci, limit, st.center, 38);
      if (!v) { const n = at(ci.bass, inRange(ci.bass, 36)); top = Math.max(top, n.midi); hold(sg.start, sg.len, () => p(n)); continue; }
      st.center = (v[0].midi + v[1].midi + v[2].midi) / 3;
      const chordTok = ns => '[' + ns.map(p).join('') + ']';
      top = Math.max(top, v[2].midi);
      if (lvl === 3) { hold(sg.start, sg.len, () => chordTok(v)); continue; }
      // levels 4 and 5 move with the beat. What a beat gets depends on where it stands in the bar, never on where the
      // chord happened to change, so the pattern keeps going through every bar.
      const whole = Math.floor(sg.len / mi.beat + 1e-9), e = mi.compound ? mi.beat / 3 : mi.beat / 2;
      const R = at(ci.bass, inRange(ci.bass, 36)), bass = R.midi <= v[0].midi - 3 ? R : v[0];
      const strong = bi => mi.triple ? bi % 3 === 0 : bi % 2 === 0;
      for (let k = 0; k < whole; k++) {
        const q = sg.start + k * mi.beat, bi = Math.round(q / mi.beat);
        if (lvl === 4) push(q, (strong(bi) ? p(bass) : chordTok(v)) + durStr(mi.beat, L));                    // ズン・チャッ
        else if (mi.compound) [v[0], v[1], v[2]].forEach((n, x) => push(q + x * e, p(n) + durStr(e, L)));     // do-mi-so on every beat
        else [strong(bi) ? v[0] : v[1], v[2]].forEach((n, x) => push(q + x * e, p(n) + durStr(e, L)));        // do-so mi-so (mi-so)
      }
      if (sg.len - whole * mi.beat > 0) hold(sg.start + whole * mi.beat, sg.len - whole * mi.beat, () => chordTok(v));   // the odd end of a short closing bar
    }
    st.top = top;
    return out.join('').trim();
  }

  // add a chord tone a third to a sixth under melody notes that fall on the beat
  function harmonize(bar, segs, mi, key, lhTop) {
    let text = bar.text; const state = new Map();
    const picks = [];
    for (const n of bar.notes) {
      if (n.midi == null) continue;
      const k = n.letter + n.oct, written = /^[\^_=]/.test(n.head);
      if (written) state.set(k, 1);
      if (n.tie || n.tiedIn || n.start % mi.beat !== 0 || n.dur < (mi.compound ? mi.beat * 2 / 3 : mi.beat)) continue;
      const sg = segs.find(s => n.start >= s.start && n.start < s.start + s.len), ci = sg && sg.chord && chordInfo(sg.chord);
      if (!ci) continue;
      let best = null;
      for (const t of ci.tones) {
        if (t.acc !== SK._keyAcc(t.letter, key.fifths)) continue;            // only notes that need no accidental
        for (let m = n.midi - 3; m >= n.midi - 9; m--) if ((m % 12 + 12) % 12 === t.pc && m >= 57 && m > lhTop + 2 && (!best || m > best.midi)) {
          const h = at(t, m);
          if (!bar.acc.has(h.letter + h.octave)) best = h;                    // and that no accidental in this bar touches
        }
      }
      if (best) picks.push({ n, h: best });
    }
    for (const { n, h } of picks.reverse()) {
      const name = h.octave >= 5 ? h.letter.toLowerCase() + "'".repeat(h.octave - 5) : h.letter + ','.repeat(4 - h.octave);
      text = text.slice(0, n.idx) + '[' + name + n.head + ']' + n.tail + text.slice(n.idx + n.len);
    }
    return text;
  }

  // ---------- assemble ----------
  A.parse = function (song) {
    if (song._p) return song._p;
    const key = parseKey(song.K), mi = meterInfo(song.M), L = TPW * eval2(song.L || '1/8');
    const texts = song.mel.split('|').map(s => s.trim()).filter(s => s.length);
    let carry = false;
    const straight = A.straight(song);
    const bars = texts.map((t, i) => { const b = tidyBar(parseBar(t, L, key, carry), L, key, mi, carry, { first: i === 0 && texts.length > 1, straight }); carry = b.tieOut; return b; });
    const chTexts = (song.ch || '').split('|').map(s => s.trim());
    let cur = null;
    const segsOf = bars.map((b, i) => {
      const toks = (chTexts[i] || '.').split(/\s+/).filter(Boolean);
      const slot = mi.bar / toks.length, segs = [];
      const from = k => k >= toks.length ? mi.bar : Math.min(mi.bar, Math.ceil(k * slot / mi.beat - 1e-9) * mi.beat);      // a chord begins on a beat
      toks.forEach((t, k) => {
        if (t !== '.') cur = t === '-' ? null : t;
        const start = from(k), len = from(k + 1) - start, last = segs[segs.length - 1];
        if (len <= 0) return;
        if (last && (t === '.' || last.chord === cur)) last.len += len; else segs.push({ start, len, chord: cur });
      });
      return segs;
    });
    return (song._p = { key, mi, L, bars, segsOf });
  };
  function eval2(f) { const [a, b] = f.split('/').map(Number); return a / b; }

  A.build = function (song, level) {
    const lvl = Math.max(1, Math.min(5, level | 0));
    const { key, mi, L, bars, segsOf } = A.parse(song);
    const st = { center: 54, lastMin: 72, top: 0 };
    const rh = [], lh = [];
    bars.forEach((b, i) => {
      const partial = b.len < mi.bar;
      let segs = segsOf[i];
      if (partial) segs = i === 0 ? [{ start: 0, len: b.len, chord: null }] : clip(segs, b.len);
      let left = '';
      if (lvl > 1) left = leftBar(b, segs, lvl, mi, key, L, st);
      rh.push(lvl === 5 ? harmonize(b, segs, mi, key, st.top) : b.text);
      lh.push(left);
    });
    const esc = s => String(s || '').replace(/[\r\n%]/g, ' ');
    const head = ['X:1', 'T:' + esc(song.t), 'C:' + esc(song.c), 'M:' + song.M, 'L:' + (song.L || '1/8'),
      mi.compound ? 'Q:3/8=' + song.Q : 'Q:1/4=' + song.Q];
    if (lvl > 1) head.push('%%score {1 | 2}', 'V:1 clef=treble', 'V:2 clef=bass');
    head.push('K:' + song.K);
    const lines = [];
    for (let i = 0; i < rh.length; i += 4) {
      const end = i + 4 >= rh.length ? ' |]' : ' |';
      lines.push((lvl > 1 ? '[V:1] ' : '') + rh.slice(i, i + 4).join(' | ') + end);
      if (lvl > 1) lines.push('[V:2] ' + lh.slice(i, i + 4).join(' | ') + end);
    }
    return head.concat(lines).join('\n') + '\n';
  };
  function clip(segs, len) {
    const out = [];
    for (const s of segs) { if (s.start >= len) break; out.push({ start: s.start, len: Math.min(s.len, len - s.start), chord: s.chord }); }
    return out;
  }
  A._parseKey = parseKey; A._meterInfo = meterInfo; A._chordInfo = chordInfo;

  root.Arranger = A;
  if (typeof module !== 'undefined' && module.exports) module.exports = A;
})(typeof globalThis !== 'undefined' ? globalThis : this);
