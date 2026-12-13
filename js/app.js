/* ピアノ譜面台 — screen logic. Engines live in score.js (notation), audio.js (decoding),
   lib/transcriber.js (note detection, loaded on first use). */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const el = (tag, props, kids) => { const e = Object.assign(document.createElement(tag), props || {}); (kids || []).forEach(k => e.append(k)); return e; };
  const SK = window.ScoreKit, AR = window.Arranger, ORIG = window.SCORE_ORIG || {};
  // the library: lead sheets (songs.js) plus the pieces that only exist as an original score
  const LIB = (window.SONGS || []).slice();
  (window.SCORE_ORIG_ONLY || []).forEach(p => { const i = LIB.findIndex(x => x.g === p.g); LIB.splice(i < 0 ? LIB.length : i, 0, p); });
  const KEY = 'fumendai.v1.';
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(KEY + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(KEY + k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // What the page is busy with is noted down while it works. A phone reloads a page when memory runs short (often
  // while the camera or the file picker is open); with the note, the page can then say what happened and go lighter.
  const work = { set(o) { ls.set('work', Object.assign({ t: Date.now() }, o)); }, clear() { ls.set('work', null); }, get() { return ls.get('work', null); } };
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const baseName = n => String(n || '').replace(/\.[^.]+$/, '');
  const lvTag = sc => sc && sc.origin === 'library' && sc.lv !== 'o' ? ' レベル' + sc.lv : '';
  const outName = sc => (sc.title || '') + lvTag(sc);
  const fileSafe = s => (String(s || '').replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim() || 'score').slice(0, 60);

  const state = { score: null, visual: null, take: null, pages: [], osmd: null, pick: null, pickUrl: null, cancel: false, busy: false, reading: false };

  // ---------- saving files (through the host when the page runs inside Claude) ----------
  const inViewer = !!(window.claude && typeof window.claude.use === 'function');
  const downloadsP = inViewer ? window.claude.use('downloads').catch(() => null) : Promise.resolve(null);
  const SAVE_ERR = {
    declined: '保存をとりやめました。', rate_limited: '少し待ってから、もう一度押してください。',
    host_unavailable: 'このアプリからはファイルを保存できません。ブラウザーかパソコンで開くと保存できます。',
    too_large: 'ファイルが大きすぎて保存できませんでした。音符の大きさを「小さめ」にしてページ数を減らしてください。',
  };
  async function saveFile(name, data) {
    const blob = data instanceof Blob ? data : new Blob([data]);
    if (inViewer) {
      const dl = await downloadsP;
      if (!dl) return { ok: false, text: 'この画面からはファイルを保存できません。ページの画像を長押しして保存してください。' };
      try { await dl.save({ filename: name, data: blob }); return { ok: true, text: name + ' を保存しました。' }; }
      catch (e) { return { ok: false, text: SAVE_ERR[e && e.code] || 'この画面では保存できませんでした。' }; }
    }
    const url = URL.createObjectURL(blob), a = el('a', { href: url, download: name });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 4000);
    return { ok: true, text: name + ' を保存しました。' };
  }
  function say(id, text, ok) { const m = $(id); m.hidden = !text; m.textContent = text || ''; m.classList.toggle('ok', !!ok); }

  const loaded = {};
  function loadScript(src) {
    if (!loaded[src]) loaded[src] = new Promise((res, rej) => { const s = el('script', { src }); s.onload = res; s.onerror = () => { delete loaded[src]; rej(new Error('部品を読み込めませんでした（' + src + '）')); }; document.head.append(s); });
    return loaded[src];
  }

  // ---------- tabs ----------
  const TABS = ['library', 'make', 'photo', 'open', 'mine'];
  function showTab(name) {
    TABS.forEach(t => { $('#tab-' + t).setAttribute('aria-selected', String(t === name)); $('#tab-' + t).tabIndex = t === name ? 0 : -1; $('#panel-' + t).hidden = t !== name; });
    if (name === 'mine') renderMine();
  }
  TABS.forEach((t, i) => {
    const b = $('#tab-' + t);
    b.addEventListener('click', () => showTab(t));
    b.addEventListener('keydown', e => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const n = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
      showTab(n); $('#tab-' + n).focus();
    });
  });

  // ---------- library: search, genres, list ----------
  const GENRES = [['all', 'すべて'], ['japan', '日本の歌'], ['baby', '赤ちゃん・わらべうた'], ['kids', 'こどもの歌'], ['folk', '世界の愛唱歌'], ['xmas', 'クリスマス'], ['hymn', '讃美歌・ゴスペル'], ['classic', 'クラシック'], ['dance', 'マーチ・ワルツ・ラグ'], ['pops', 'なつかしのポピュラー']];
  const GNAME = Object.fromEntries(GENRES);
  // search ignores kana type, case, spaces and punctuation
  const fold = t => String(t || '').toLowerCase().normalize('NFKC').replace(/[\u30a1-\u30f6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/[\s・、。，,.'’\-‐–—ー（）()「」\/／]/g, '');
  const lib = { genre: 'all', rows: [], heads: [] };
  function markShelf() { const cur = state.score && state.score.origin === 'library' ? state.score.id : null; lib.rows.forEach(r => { if (r.p.id === cur) r.btn.setAttribute('aria-current', 'true'); else r.btn.removeAttribute('aria-current'); }); }
  function renderShelf() {
    const g = $('#genres'); g.textContent = '';
    GENRES.forEach(([id, name]) => {
      const n = id === 'all' ? LIB.length : LIB.filter(p => p.g === id).length;
      const b = el('button', { type: 'button', textContent: name + ' ' + n });
      b.dataset.g = id; b.setAttribute('aria-pressed', String(id === lib.genre));
      b.addEventListener('click', () => { lib.genre = id; [...g.children].forEach(x => x.setAttribute('aria-pressed', String(x.dataset.g === id))); filterShelf(); $('#songs').scrollTop = 0; });
      g.append(b);
    });
    const ul = $('#songs'); ul.textContent = ''; lib.rows = []; lib.heads = [];
    let last = null;
    LIB.forEach(p => {
      if (p.g !== last) { last = p.g; const h = el('li', { className: 'gh', textContent: GNAME[p.g] || '' }); lib.heads.push({ g: p.g, li: h }); ul.append(h); }
      const btn = el('button', { className: 'song', type: 'button' }, [el('b', { textContent: p.t }), el('small', { textContent: [p.c, p.en].filter(Boolean).join('　') })]);
      if (ORIG[p.id]) btn.append(el('span', { className: 'chip level', textContent: p.mel ? '原曲あり' : '原曲' }));
      btn.addEventListener('click', () => openLibrary(p.id, true));
      const li = el('li', {}, [btn]);
      lib.rows.push({ p, li, btn, key: fold([p.t, p.y, p.c, p.en].join(' ')) });
      ul.append(li);
    });
    filterShelf();
  }
  function filterShelf() {
    const raw = $('#q').value.trim(), q = fold(raw), seen = {};
    let n = 0;
    lib.rows.forEach(r => { const ok = (lib.genre === 'all' || r.p.g === lib.genre) && (!q || r.key.includes(q)); r.li.hidden = !ok; if (ok) { n++; seen[r.p.g] = true; } });
    lib.heads.forEach(h => { h.li.hidden = lib.genre !== 'all' || !seen[h.g]; });
    $('#songs').hidden = n === 0;
    $('#lib-count').textContent = n === 0 ? '「' + raw + '」に合う曲は見つかりませんでした。曲名の一部やカタカナ・英語でもさがせます。'
      : (raw ? '「' + raw + '」 ' : '') + n + '曲' + (lib.genre !== 'all' ? '（' + GNAME[lib.genre] + '）' : '');
  }
  $('#q').addEventListener('input', debounce(filterShelf, 120));
  const listenMode = () => $('#mode-light').checked ? 'light' : $('#mode-quick').checked ? 'quick' : 'thorough';
  const setListenMode = m => { const r = $('#mode-' + m); if (r) { r.checked = true; ls.set('mode', m); } };
  { const m = ls.get('mode', 'thorough'); if (m === 'quick' || m === 'light') $('#mode-' + m).checked = true; }
  document.querySelectorAll('input[name="listen-mode"]').forEach(r => r.addEventListener('change', () => ls.set('mode', listenMode())));

  // ---------- difficulty: levels 1-5 are arranged from the melody and chords, 「原曲」 is the original score ----------
  state.level = Math.max(1, Math.min(5, +ls.get('level', 2) || 2));
  state.wantOrig = !!ls.get('orig', false);
  function libScore(p) {
    const orig = ORIG[p.id], useOrig = !p.mel || (state.wantOrig && !!orig);
    return { id: p.id, kind: 'abc', abc: useOrig ? orig : AR.build(p, state.level), title: p.t, composer: p.c, origin: 'library', song: p, lv: useOrig ? 'o' : state.level };
  }
  function openLibrary(id, scroll) {
    const p = LIB.find(x => x.id === id) || LIB[0];
    showScore(libScore(p), scroll);
    ls.set('last', p.id);
  }
  function syncLevels() {
    const sc = state.score, on = !!sc && sc.origin === 'library';
    $('#levels').hidden = !on;
    if (!on) return;
    const p = sc.song, orig = !!ORIG[p.id];
    document.querySelectorAll('#levels [data-lv]').forEach(b => {
      const v = b.dataset.lv;
      b.setAttribute('aria-pressed', String(String(sc.lv) === v));
      b.disabled = v === 'o' ? !orig : !p.mel;
    });
    const note = $('#lv-note'); note.textContent = '';
    if (sc.lv === 'o') note.append(el('b', { textContent: '原曲' }), p.mel ? '　作曲者の書いたとおりの楽譜です。' : '　この曲は原曲の楽譜だけです。');
    else { const L = AR.LEVELS[sc.lv - 1]; note.append(el('b', { textContent: 'レベル' + L.n + '「' + L.name + '」' }), '　' + L.note); }
  }
  document.querySelectorAll('#levels [data-lv]').forEach(b => b.addEventListener('click', () => {
    const sc = state.score; if (!sc || sc.origin !== 'library') return;
    const v = b.dataset.lv;
    if (v === 'o') state.wantOrig = true; else { state.wantOrig = false; state.level = +v; ls.set('level', state.level); }
    ls.set('orig', state.wantOrig);
    const y = window.scrollY;
    showScore(libScore(sc.song), false);
    window.scrollTo(0, y);
  }));

  // ---------- the sheet ----------
  const MAGS = [0.6, 0.7, 0.8, 0.9, 1, 1.15, 1.3, 1.5, 1.75, 2];
  state.mag = +ls.get('mag', 1) || 1;            // remembered note size
  state.names = !!ls.get('names', false);         // ドレミ under the notes
  state.fingers = ['all', 'key'].indexOf(ls.get('fingers', 'off')) >= 0 ? ls.get('fingers', 'off') : 'off';   // finger numbers: off, on every note, or only where the hand moves
  function showScore(sc, scroll) {
    stopPlay();
    state.score = sc; state.visual = null; state.osmd = null;
    clearPages();
    $('#adjust').hidden = !sc.take;
    const xml = sc.kind === 'xml';
    ['#play', '#rb-play', '#names', '#rb-names', '#fingers', '#rb-fingers', '#save-midi', '#save-abc', '#editor', '#phead'].forEach(id => { $(id).hidden = xml; });
    // a score of one's own (read from a photo, made from sound, opened from a file) can be given its title here
    $('#titlebox').hidden = xml || sc.origin === 'library';
    if (document.activeElement !== $('#title-input')) $('#title-input').value = sc.title || '';
    if (!xml && document.activeElement !== $('#abc-text')) $('#abc-text').value = sc.abc;
    renderScreen();
    markShelf(); syncLevels();
    if (scroll) $('#desk').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // the number of the first bar in each system
  function systemBarNumbers(tune) {
    const out = []; let n = 1;
    try { if (tune.getPickupLength && tune.getPickupLength() > 0) n = 0; } catch (e) { /* no pickup info */ }
    for (const line of tune.lines || []) {
      if (!line.staff) continue;
      out.push(n);
      let seen = false;
      for (const e of line.staff[0].voices[0]) { if (e.el_type === 'note') seen = true; else if (e.el_type === 'bar' && seen) { n++; seen = false; } }
    }
    return out;
  }
  // what is drawn: the score itself, with finger numbers and note names written in when they are switched on.
  // The stored score, the editor, playback and the ABC/MIDI files stay as they are.
  const abcForDisplay = sc => {
    const head = SK.splitHead(sc.abc); let src = head.body;
    if (state.fingers !== 'off' && window.Fingering) src = window.Fingering.annotate(src, state.fingers, ABCJS);
    if (state.names) src = SK.withNoteNames(src);
    return { head, src };
  };

  // ---------- drawing a score as one picture per system ----------
  // The notation library draws one tall picture, cuts it into systems, and leaves a fixed height (and, when drawn
  // small, a fixed width) on the element it drew into. Three things went wrong with that and are put right here:
  // the fixed height was a little too short for the systems, so the end of every score was cut off; every cut was
  // made at the bottom edge of the system above, so marks reaching up past it (high notes, 1st/2nd endings) lost
  // their tops; and a short last line stopped in the middle of the paper as if the music broke off.
  function fitSystems(host, scale, want) {
    host.style.height = ''; host.style.width = ''; host.style.overflow = '';
    const svgs = [...host.querySelectorAll('svg')], box = e => { try { return e.getBBox(); } catch (x) { return null; } };
    // A 1st/2nd ending that begins with the first bar of a line is drawn by the library at the very end of the line
    // above, out past the staff, and the line it belongs to gets the bracket without its number. Put it where it belongs.
    svgs.forEach((svg, i) => {
      const next = svgs[i + 1]; if (!next) return;
      let end = 0; for (const st of svg.querySelectorAll('.abcjs-staff')) { const b = box(st); if (b) end = Math.max(end, b.x + b.width); }
      for (const d of [...svg.querySelectorAll('.abcjs-ending')]) {
        const label = d.querySelector('text'), db = box(d);
        if (!end || !label || !db || db.x < end - 1.5) continue;
        const cont = [...next.querySelectorAll('.abcjs-ending')].find(c => !c.querySelector('text')), cb = cont && box(cont), line = cont && cont.querySelector('path');
        if (!cb || !line) continue;
        const x = cb.x + 5, y = cb.y + (parseFloat(label.getAttribute('y')) - db.y);
        if (!isFinite(y)) continue;
        label.setAttribute('x', x); label.setAttribute('y', y); label.querySelectorAll('tspan[x]').forEach(t => t.setAttribute('x', x));
        line.setAttribute('d', line.getAttribute('d') + ' M ' + cb.x + ' ' + cb.y + ' L ' + cb.x + ' ' + (cb.y + 20));
        cont.append(label); d.remove();
      }
    });
    let staff = 0, marks = 0; const wide = [];
    for (const svg of svgs) {
      const g = svg.querySelector(':scope > g'), vb = svg.viewBox && svg.viewBox.baseVal;
      if (!g || !vb || !vb.width) continue;
      const bb = box(g);
      if (!bb || (!bb.width && !bb.height)) continue;
      // every system gets the box of its own marks, with a little air for the thickness of the lines
      const top = Math.min(vb.y, bb.y - 2), bottom = Math.max(vb.y + vb.height, bb.y + bb.height + 2), h = bottom - top;
      if (top !== vb.y || h !== vb.height) {
        svg.setAttribute('viewBox', vb.x + ' ' + top + ' ' + vb.width + ' ' + h); svg.setAttribute('height', h);
        if (svg.parentNode && svg.parentNode !== host) svg.parentNode.style.height = h * scale + 'px';
      }
      let end = 0;
      for (const st of svg.querySelectorAll('.abcjs-staff')) { const sb = box(st); if (sb) end = Math.max(end, (sb.x + sb.width) * scale); }
      // The library's lines come out a little long or short of the width asked for, and once one line is long it
      // makes all the following ones that long too. A system that is within 6% is drawn that much narrower or wider,
      // so that every staff ends at exactly the same place.
      let k = 1;
      if (end && Math.abs(end - want) > 0.2 && Math.abs(end - want) <= want * 0.06) {
        k = want / end;
        svg.setAttribute('viewBox', vb.x + ' ' + top + ' ' + vb.width / k + ' ' + h); svg.setAttribute('preserveAspectRatio', 'none');
      }
      else if (end > want) wide.push({ svg, k: want / end });
      marks = Math.max(marks, (bb.x + bb.width) * scale * k); staff = Math.max(staff, end * k);
    }
    return { staff, marks, wide };                  // right ends of the longest staff and of the furthest mark, in pixels
  }
  // o: { scale, width (pixels available), padRight, wrap(effective width) }. Returns { tune, scale }.
  function drawAbc(host, src, o) {
    let scale = o.scale || 1, tune = null, padR = Math.ceil((o.padRight || 6) * Math.max(1, scale));
    const least = scale * 0.8;
    const render = extra => {
      const v = ABCJS.renderAbc(host, src, Object.assign({ add_classes: true, scale, staffwidth: o.width - padR - 1, oneSvgPerLine: true, paddingleft: 0, paddingright: padR, paddingtop: 0, paddingbottom: 0 }, extra));
      return v && v[0];
    };
    const barsPerLine = t => (t && t.lines || []).filter(l => l.staff).map(l => l.staff[0].voices[0].filter(e => e.el_type === 'bar').length);
    const lastEnd = () => { const all = host.querySelectorAll('svg'), last = all[all.length - 1]; let e = 0; if (last) for (const st of last.querySelectorAll('.abcjs-staff')) { try { const b = st.getBBox(); e = Math.max(e, b.x + b.width); } catch (x) { /* not drawn */ } } return e * scale; };
    for (let pass = 0; pass < 4; pass++) {
      const want = o.width - padR - 1, wrap = { wrap: o.wrap(o.width / scale) };
      tune = render(wrap);
      // The last line is stretched to the full width like the others. Asking the library for that while it divides the
      // music into lines makes it give up dividing on some scores, so its line breaks are taken over and the score is
      // drawn once more with exactly those breaks.
      const lines = tune && tune.lines || [], a = barsPerLine(tune), end = lastEnd();
      if (a.length && end && end < want - 3 && !lines.slice(lines.findIndex(l => l.staff)).some(l => !l.staff)) {
        const breaks = []; let n = 0; for (let k = 0; k < a.length - 1; k++) { n += a[k]; breaks.push(n - 1); }
        let t2 = null; try { t2 = render({ lineBreaks: [breaks], format: { stretchlast: 1 } }); } catch (e) { t2 = null; }
        if (t2 && barsPerLine(t2).join() === a.join()) tune = t2; else tune = render(wrap);
      }
      const m = fitSystems(host, scale, want);
      const long = Math.max(0, m.staff - want), past = Math.max(0, m.marks - m.staff);
      if (long > 0.75 && (pass === 3 || scale <= least + 1e-9)) {
        // still too much music in some bar for this width: those systems alone are drawn smaller, so that nothing runs off the paper
        for (const w of m.wide) {
          const vb = w.svg.viewBox.baseVal, h = vb.height;
          w.svg.setAttribute('viewBox', vb.x + ' ' + vb.y + ' ' + vb.width / w.k + ' ' + h); w.svg.setAttribute('height', h * w.k);
          if (w.svg.parentNode && w.svg.parentNode !== host) w.svg.parentNode.style.height = h * w.k * scale + 'px';
        }
        break;
      }
      if (pass === 3 || (long <= 0.75 && m.marks <= o.width - 0.5)) break;
      if (long > 0.75) scale = Math.max(least, scale * want / m.staff * 0.997);       // bars that cannot be squeezed into the width: draw the score a little smaller
      else {
        // ties and endings that run on to the next line end past the staff: ask for a staff that much shorter
        const pad = Math.ceil(1 + past);
        if (pad <= padR) break;
        padR = Math.min(pad, Math.round(o.width * 0.12));
      }
    }
    return { tune, scale };
  }

  let lastW = 0;
  function renderScreen() {
    const sc = state.score, paper = $('#paper');
    if (!sc) return;
    paper.style.height = ''; paper.style.width = ''; paper.style.overflow = '';       // nothing left over from the score before
    const w = Math.max(240, Math.floor(paper.clientWidth));
    lastW = w;
    ['#names', '#rb-names'].forEach(id => $(id).setAttribute('aria-pressed', String(state.names)));
    ['#fingers', '#rb-fingers'].forEach(id => { const b = $(id); b.setAttribute('aria-pressed', String(state.fingers !== 'off')); b.textContent = state.fingers === 'all' ? '指番号 全部' : state.fingers === 'key' ? '指番号 要所' : '指番号'; });
    if (sc.kind === 'xml') { renderXml(sc, paper, w); return; }
    paper.className = '';
    const z = state.mag;
    try {
      const { head, src } = abcForDisplay(sc);
      $('#score-title').textContent = head.title || sc.title || '無題';
      $('#score-composer').textContent = head.composer || sc.composer || '';
      state.visual = drawAbc(paper, src, { scale: z, width: w, padRight: state.names ? 8 : 6,
        wrap: eff => ({ minSpacing: 1.7, maxSpacing: 2.8, preferredMeasuresPerLine: eff < 470 ? 2 : eff < 780 ? 3 : 4 }) }).tune;
      const nums = state.visual ? systemBarNumbers(state.visual) : []; let k = 0;
      [...paper.children].forEach(div => {
        if (!div.querySelector || !div.querySelector('.abcjs-staff')) return;
        div.classList.add('sys');
        const n = nums[k++];
        if (k > 1 && n != null) div.append(el('span', { className: 'barno', textContent: n }));
      });
    } catch (e) { paper.textContent = '楽譜を描けませんでした（' + e.message + '）。楽譜データを確かめてください。'; }
  }
  async function renderXml(sc, paper, w) {
    paper.className = 'xml'; paper.textContent = '楽譜を組んでいます…';
    try {
      await loadScript('lib/opensheetmusicdisplay.min.js');
      if (state.score !== sc) return;
      paper.textContent = '';
      const osmd = new window.opensheetmusicdisplay.OpenSheetMusicDisplay(paper, { autoResize: false, backend: 'svg', drawTitle: true, drawPartNames: false });
      await osmd.load(sc.xml);
      if (state.score !== sc) return;
      osmd.zoom = state.mag * (w < 520 ? 0.62 : 0.9);
      osmd.render();
      state.osmd = osmd;
      const t = osmd.Sheet && osmd.Sheet.TitleString;
      if (t && (!sc.title || sc.titleFromFile)) { sc.title = t; sc.titleFromFile = false; }
    } catch (e) { paper.textContent = 'この MusicXML を表示できませんでした（' + (e && e.message || e) + '）。'; }
  }
  function zoomBy(d) {
    let i = MAGS.reduce((b, z, k) => Math.abs(z - state.mag) < Math.abs(MAGS[b] - state.mag) ? k : b, 0);
    i = Math.max(0, Math.min(MAGS.length - 1, i + d));
    state.mag = MAGS[i]; ls.set('mag', state.mag);
    stopPlay(); renderScreen();
  }
  ['#zoom-in', '#rb-in'].forEach(id => $(id).addEventListener('click', () => zoomBy(1)));
  ['#zoom-out', '#rb-out'].forEach(id => $(id).addEventListener('click', () => zoomBy(-1)));
  function toggleNames() { state.names = !state.names; ls.set('names', state.names); stopPlay(); clearPages(); renderScreen(); }
  ['#names', '#rb-names'].forEach(id => $(id).addEventListener('click', toggleNames));
  // finger numbers: off → on every note → only where the hand moves → off
  function toggleFingers() { state.fingers = state.fingers === 'off' ? 'all' : state.fingers === 'all' ? 'key' : 'off'; ls.set('fingers', state.fingers); stopPlay(); clearPages(); renderScreen(); }
  ['#fingers', '#rb-fingers'].forEach(id => $(id).addEventListener('click', toggleFingers));
  if (window.ResizeObserver) new ResizeObserver(debounce(() => { const w = Math.floor($('#paper').clientWidth); if (w && Math.abs(w - lastW) > 4) { stopPlay(); renderScreen(); } }, 180)).observe($('#paper'));

  // full-screen reading: only the paper and a small floating bar remain
  function setReading(on) {
    if (state.reading === on) return;
    state.reading = on;
    document.documentElement.classList.toggle('reading', on);
    const root = document.documentElement;
    if (on) {
      try { const p = root.requestFullscreen ? root.requestFullscreen() : root.webkitRequestFullscreen && root.webkitRequestFullscreen(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* stays in-page */ }
      window.scrollTo(0, 0);
    } else {
      try { if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {}); } catch (e) { /* not full screen */ }
      $('#desk').scrollIntoView({ block: 'start' });
    }
    requestAnimationFrame(renderScreen);
  }
  $('#read').addEventListener('click', () => setReading(true));
  $('#rb-close').addEventListener('click', () => setReading(false));
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && state.reading) setReading(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && state.reading) setReading(false); });

  // ---------- playback: a small built-in piano-like synth ----------
  const player = { ctx: null, timer: null, tc: null, wait: null, now: [], sys: null };
  const playButtons = on => document.querySelectorAll('.playbtn').forEach(b => { b.textContent = on ? '■ 停止' : '▶ 再生'; b.setAttribute('aria-pressed', String(on)); });
  function clearNow() { player.now.forEach(e => e.classList && e.classList.remove('now')); player.now = []; }
  function stopPlay() {
    clearInterval(player.timer); player.timer = null;
    clearTimeout(player.wait);
    if (player.tc) { try { player.tc.stop(); } catch (e) { /* already stopped */ } player.tc = null; }
    clearNow(); player.sys = null;
    if (player.ctx) { try { player.ctx.close(); } catch (e) { /* closed */ } player.ctx = null; }
    playButtons(false);
  }
  // colour the notes that are sounding and keep their system in view
  function onBeat(ev) {
    clearNow();
    if (!ev || !ev.elements) return;
    const els = [];
    ev.elements.forEach(g => (g || []).forEach(e => { if (e && e.classList) { e.classList.add('now'); els.push(e); } }));
    player.now = els;
    const sys = els[0] && els[0].closest && els[0].closest('.sys');
    if (sys && sys !== player.sys) { player.sys = sys; try { sys.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { sys.scrollIntoView(); } }
  }
  function voice(ctx, out, e, t0) {
    const f = 440 * Math.pow(2, (e.midi - 69) / 12), t = t0 + e.t, d = Math.max(0.1, e.d);
    const peak = 0.2 * (0.4 + 0.6 * (e.v || 0.8)) * Math.min(1.2, Math.pow(330 / f, 0.3));
    const g = ctx.createGain(), tA = t + 0.006, tB = Math.min(t + d, tA + 0.28), tC = t + d, tD = tC + 0.16;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, tA);
    g.gain.exponentialRampToValueAtTime(peak * 0.42, tB);
    if (tC > tB + 0.01) g.gain.exponentialRampToValueAtTime(peak * Math.max(0.06, 0.42 * Math.exp(-(tC - tB) * 0.9)), tC);
    g.gain.exponentialRampToValueAtTime(0.0001, tD);
    g.connect(out);
    [['triangle', 1, 1], ['sine', 2, 0.28], ['sine', 3, 0.1]].forEach(([type, mul, lvl]) => {
      if (f * mul > 9000) return;
      const o = ctx.createOscillator(), og = ctx.createGain();
      o.type = type; o.frequency.value = f * mul; og.gain.value = lvl;
      o.connect(og); og.connect(g); o.start(t); o.stop(tD + 0.05);
    });
  }
  function play() {
    if (player.ctx) { stopPlay(); return; }
    const v = state.visual; if (!v) return;
    let ev = [];
    try {
      const a = v.setUpAudio(), mf = v.getMeterFraction(), whole = v.millisecondsPerMeasure() / 1000 / (mf.num / mf.den);
      a.tracks.forEach(tr => tr.forEach(e => { if (e.cmd === 'note') ev.push({ t: e.start * whole, d: e.duration * whole, midi: e.pitch, v: e.volume / 127 }); }));
    } catch (e) { say('#desk-msg', 'この楽譜は再生できませんでした。'); return; }
    if (!ev.length) return;
    ev.sort((x, y) => x.t - y.t);
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    let ctx;
    try { ctx = player.ctx = new AC(); if (ctx.resume) ctx.resume(); } catch (e) { say('#desk-msg', 'この画面では音を出せませんでした。'); return; }
    const out = ctx.createGain(); out.gain.value = 0.9;
    const comp = ctx.createDynamicsCompressor(); out.connect(comp); comp.connect(ctx.destination);
    const t0 = ctx.currentTime + 0.12, total = Math.max(...ev.map(e => e.t + e.d));
    let i = 0;
    playButtons(true);
    try {
      player.tc = new ABCJS.TimingCallbacks(v, { eventCallback: onBeat });
      player.wait = setTimeout(() => { if (player.ctx === ctx && player.tc) player.tc.start(); }, 120);
    } catch (e) { player.tc = null; }
    const tick = () => {
      if (player.ctx !== ctx) return;
      const now = ctx.currentTime;
      while (i < ev.length && t0 + ev[i].t < now + 0.6) voice(ctx, out, ev[i++], t0);
      if (now - t0 > total + 0.5) stopPlay();
    };
    player.timer = setInterval(tick, 100); tick();
  }
  document.querySelectorAll('.playbtn').forEach(b => b.addEventListener('click', play));

  // ---------- my scores ----------
  function saveMine() {
    const sc = state.score; if (!sc) return;
    const data = sc.kind === 'xml' ? sc.xml : sc.abc;
    if (data.length > 1500000) { say('#desk-msg', 'この楽譜は大きすぎてマイ楽譜に入りません。PDF で書き出してください。'); return; }
    const list = ls.get('mine', []);
    list.unshift({ id: 'm' + Date.now().toString(36), title: (sc.title || '無題') + (lvTag(sc) ? '（' + lvTag(sc).trim() + '）' : ''), composer: sc.composer || '', kind: sc.kind, data, saved: new Date().toISOString() });
    if (ls.set('mine', list)) say('#desk-msg', '「' + (sc.title || '無題') + '」をマイ楽譜に保存しました。', true);
    else say('#desk-msg', '保存できませんでした。このブラウザーの保存領域が使えないか、いっぱいです。PDF か ABC テキストで書き出してください。');
  }
  $('#save-mine').addEventListener('click', saveMine);
  function renderMine() {
    const list = ls.get('mine', []), ul = $('#mine-list'); ul.textContent = '';
    $('#mine-empty').hidden = list.length > 0;
    list.forEach(it => {
      const when = new Date(it.saved);
      const open = el('button', { className: 'btn small', textContent: '開く', type: 'button' });
      const del = el('button', { className: 'btn small', textContent: '削除', type: 'button' });
      open.addEventListener('click', () => showScore({ id: it.id, kind: it.kind, abc: it.kind === 'abc' ? it.data : undefined, xml: it.kind === 'xml' ? it.data : undefined, title: it.title, composer: it.composer, origin: 'mine', label: 'マイ楽譜' }, true));
      del.addEventListener('click', () => {
        if (del.dataset.sure) { ls.set('mine', ls.get('mine', []).filter(x => x.id !== it.id)); renderMine(); return; }
        del.dataset.sure = '1'; del.textContent = '本当に削除'; setTimeout(() => { delete del.dataset.sure; del.textContent = '削除'; }, 3000);
      });
      ul.append(el('li', {}, [el('div', {}, [el('b', { textContent: it.title }), el('small', { textContent: (it.composer ? it.composer + '　' : '') + when.toLocaleDateString('ja-JP') + ' ' + when.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) })]), open, del]));
    });
  }

  // ---------- opening score files ----------
  const field = (abc, f) => { const m = abc.match(new RegExp('^' + f + ':\\s*(.+)$', 'm')); return m ? m[1].trim() : ''; };
  async function openScoreFile(file) {
    say('#open-msg', '');
    const name = file.name.toLowerCase();
    try {
      if (/\.(mid|midi)$/.test(name)) {
        const midi = SK.parseMidi(await file.arrayBuffer());
        state.take = { kind: 'midi', midi, fileName: file.name, opts: defaultOpts(baseName(file.name)) };
        if (!rebuildTake(true)) throw new Error('音符が見つかりません');
      } else if (/\.mxl$/.test(name)) {
        const bin = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsBinaryString(file); });
        showScore({ id: 'file', kind: 'xml', xml: bin, title: baseName(file.name), titleFromFile: true, origin: 'file', label: 'MusicXML' }, true);
      } else if (/\.(musicxml|xml)$/.test(name)) {
        const text = await file.text();
        if (!/<score-(partwise|timewise)/.test(text)) throw new Error('MusicXML の楽譜ではないようです');
        showScore({ id: 'file', kind: 'xml', xml: text, title: baseName(file.name), titleFromFile: true, origin: 'file', label: 'MusicXML' }, true);
      } else {
        const text = await file.text();
        if (!/^\s*K:/m.test(text)) throw new Error('ABC 記法の楽譜ではないようです（K: の行がありません）');
        showScore({ id: 'file', kind: 'abc', abc: text, title: field(text, 'T') || baseName(file.name), composer: field(text, 'C'), origin: 'file', label: 'ABC' }, true);
      }
    } catch (e) { say('#open-msg', '開けませんでした：' + (e && e.message || e)); }
  }
  // ---------- photos of printed music ----------
  // A camera picture is 12 to 48 megapixels and a phone has little memory to spare, so the photo is never copied
  // at full size: it is drawn a band at a time, already at the size the reader works at, and kept as grey levels.
  const PHOTO_SIDE = 4000, PHOTO_SIDE_LITE = 2800;
  async function photoGray(file, side) {
    const url = URL.createObjectURL(file), im = new Image();
    try {
      await new Promise((res, rej) => { im.onload = res; im.onerror = () => rej(new Error('画像を開けません')); im.src = url; });
      const w0 = im.naturalWidth, h0 = im.naturalHeight; if (!w0 || !h0) throw new Error('画像を開けません');
      const k = Math.min(1, side / Math.max(w0, h0)), w = Math.max(1, Math.round(w0 * k)), h = Math.max(1, Math.round(h0 * k));
      // Best is a decode straight to (about) the wanted size: the full-size picture then never exists in memory.
      // A result is accepted only if it has the shape the picture is shown in, i.e. it is turned the same way.
      let src = im, sw = w0, sh = h0;
      const shaped = (a, b) => Math.abs(a / b - w0 / h0) < 0.01;
      const eighths = Math.max(1, Math.min(8, Math.ceil(8 * Math.max(w / w0, h / h0) - 1e-6)));           // JPEG can be decoded at n/8 size
      if (eighths < 8 && /jpe?g$/i.test(file.type || file.name) && window.ImageDecoder && window.VideoFrame && 'rotation' in VideoFrame.prototype) {
        try {
          const dec = new ImageDecoder({ data: file.stream(), type: 'image/jpeg', desiredWidth: Math.ceil(w0 * eighths / 8), desiredHeight: Math.ceil(h0 * eighths / 8) });
          const f = (await dec.decode()).image; dec.close();
          // (the frame is turned into a plain picture once: drawing bands from the frame itself copies it every time)
          const bm = f.displayWidth >= w * 0.95 && shaped(f.displayWidth, f.displayHeight) ? await createImageBitmap(f) : null; f.close();
          if (bm && shaped(bm.width, bm.height)) { src = bm; sw = bm.width; sh = bm.height; } else if (bm) bm.close();
        } catch (e) { /* the next way */ }
      }
      if (src === im && window.createImageBitmap) {
        try {
          const bm = await createImageBitmap(file, k < 1 ? { imageOrientation: 'from-image', resizeWidth: w, resizeQuality: 'high' } : { imageOrientation: 'from-image' });
          if (bm.width === w && Math.abs(bm.height - h) <= 2) { src = bm; sw = bm.width; sh = bm.height; } else if (bm.close) bm.close();
        } catch (e) { /* older browsers: the picture itself is drawn, below */ }
      }
      if (src !== im) im.src = '';
      const rows = Math.max(4, Math.floor(1e6 / w)), gray = new Uint8Array(w * h);
      const c = el('canvas', { width: w, height: Math.min(rows, h) }), g = c.getContext('2d', { willReadFrequently: true });
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      for (let y = 0, band = 0; y < h; y += rows, band++) {
        const hs = Math.min(rows, h - y);
        g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.drawImage(src, 0, y * sh / h, sw, hs * sh / h, 0, 0, w, hs);
        const d = g.getImageData(0, 0, w, hs).data;
        for (let i = 0, o = y * w, e = w * hs; i < e; i++) gray[o + i] = 0.299 * d[4 * i] + 0.587 * d[4 * i + 1] + 0.114 * d[4 * i + 2];
        if (band % 4 === 3) await sleep(0);
      }
      if (src !== im && src.close) src.close();
      c.width = c.height = 1;
      return { gray, width: w, height: h };
    } finally { im.onload = im.onerror = null; im.src = ''; URL.revokeObjectURL(url); }
  }
  // a small picture of the page for the strip under the button, made from the grey levels (no second decode of the photo)
  function photoThumb(pg, label) {
    const hh = 240, k = pg.height / hh, ww = Math.max(1, Math.round(pg.width / k)), c = el('canvas', { width: ww, height: hh }), g = c.getContext('2d'), im = g.createImageData(ww, hh);
    for (let y = 0; y < hh; y++) for (let x = 0; x < ww; x++) { const v = pg.gray[Math.min(pg.height - 1, Math.floor((y + 0.5) * k)) * pg.width + Math.min(pg.width - 1, Math.floor((x + 0.5) * k))], q = 4 * (y * ww + x); im.data[q] = im.data[q + 1] = im.data[q + 2] = v; im.data[q + 3] = 255; }
    g.putImageData(im, 0, 0); c.setAttribute('role', 'img'); c.setAttribute('aria-label', label);
    return c;
  }
  // pages: [{ gray, width, height }]. Their memory is handed over to the reader, not copied; `again` makes them afresh.
  function readPhotos(pages, title, onProgress, again) {
    return new Promise(async (resolve, reject) => {
      let worker = null;
      try { worker = new Worker('js/omr-worker.js'); } catch (e) { worker = null; }
      const here = async () => { await loadScript('js/omr.js'); await sleep(30); const imgs = pages.every(p => p.gray.length) ? pages : await again(); const r = window.OMR.read(imgs, { title }); resolve(r ? { abc: r.abc, info: r.info } : null); };
      if (!worker) { try { await here(); } catch (e) { reject(e); } return; }
      let started = false;
      worker.onmessage = ev => { started = true; const m = ev.data; if (m.progress != null) onProgress(m.progress); else { worker.terminate(); if (m.error) reject(new Error(m.error)); else resolve(m.result); } };
      worker.onerror = async () => { worker.terminate(); if (started) { reject(new Error('読み取りの途中で止まりました')); return; } try { await here(); } catch (e) { reject(e); } };
      try { worker.postMessage({ images: pages, title }, pages.map(p => p.gray.buffer)); }
      catch (e) { worker.terminate(); try { await here(); } catch (e2) { reject(e2); } }
    });
  }
  async function openPhotos(files) {
    files = [...files].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|bmp|heic)$/i.test(f.name));
    if (!files.length || state.busy) return;
    state.busy = true; say('#photo-msg', '');
    const lite = !!ls.get('photoLite', false), side = lite ? PHOTO_SIDE_LITE : PHOTO_SIDE;
    work.set({ kind: 'photo', lite });
    const bar = $('#photo-bar'), prog = (label, f) => { $('#photo-progress').hidden = false; $('#photo-label').textContent = label; bar.classList.toggle('busy', f == null); bar.firstElementChild.style.width = f == null ? '' : (f * 100).toFixed(0) + '%'; };
    const thumbs = $('#photo-thumbs'); thumbs.textContent = ''; thumbs.hidden = true;
    try {
      const load = async show => {
        const pages = [];
        for (let i = 0; i < files.length; i++) {
          if (show) { prog('写真を開いています（' + (i + 1) + ' / ' + files.length + '）', null); await sleep(30); }
          try { pages.push(await photoGray(files[i], side)); } catch (e) { throw userErr('「' + files[i].name + '」を画像として開けませんでした。JPEG か PNG で試してください。'); }
          if (show) thumbs.append(photoThumb(pages[i], (i + 1) + ' ページ目の写真'));
        }
        return pages;
      };
      const pages = await load(true);
      prog('楽譜を読み取っています', files.length > 1 ? 0 : null);
      const title = baseName(files[0].name);
      const res = await readPhotos(pages, title, f => prog('楽譜を読み取っています', files.length > 1 ? f : null), () => load(false));
      if (!res || !res.info.notes) throw userErr('五線や音符を見つけられませんでした。紙を平らにして、真上から明るい場所で撮った写真で試してください。楽譜が小さく写っているときは、近づいて1ページを分けて撮ると読み取りやすくなります。');
      const I = res.info;
      thumbs.hidden = false;
      state.take = null;
      showScore({ id: 'photo', kind: 'abc', abc: res.abc, title, origin: 'photo', label: '写真から' }, true);
      say('#photo-msg', I.systems + ' 段・' + I.bars + ' 小節・' + I.notes + ' 個の音符を読み取りました。' + (I.oddBars ? '拍の数が合わない小節が ' + I.oddBars + ' つあります（読み違いのある所です）。' : '') + '元の写真と見くらべて、ちがう所は「楽譜データ（ABC）を手で直す」で直してください。' + (I.skipped ? '（段の組み方がほかとちがう ' + I.skipped + ' 段は飛ばしました。）' : ''), true);
    } catch (e) {
      say('#photo-msg', e && e.user ? e.message : '読み取りの途中で止まりました（' + (e && e.message || e) + '）。');
    } finally { $('#photo-progress').hidden = true; state.busy = false; work.clear(); }
  }
  // while a picker (or the camera) is open the page is the likeliest to be reloaded: note which one it was
  [['media-file', 'make'], ['photo-file', 'photo'], ['score-file', 'open']].forEach(([id, tab]) => {
    const inp = $('#' + id), done = () => { const w = work.get(); if (w && w.kind === 'pick') work.clear(); };
    inp.addEventListener('click', () => { if (!state.busy) work.set({ kind: 'pick', tab }); });
    inp.addEventListener('change', done); inp.addEventListener('cancel', done);
  });
  { // closed without choosing, on browsers that do not say so: a later sign of life in the page settles it
    const stale = () => { const w = work.get(); if (w && w.kind === 'pick' && Date.now() - w.t > 1500) work.clear(); };
    window.addEventListener('focus', () => setTimeout(stale, 4000));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) setTimeout(stale, 4000); });
    document.addEventListener('pointerdown', stale);
  }
  $('#photo-file').addEventListener('change', e => { const fs = e.target.files; if (fs && fs.length) openPhotos(fs); e.target.value = ''; });
  $('#score-file').addEventListener('change', e => { const f = e.target.files[0]; if (f) openScoreFile(f); e.target.value = ''; });

  // ---------- from sound to score ----------
  function defaultOpts(title) {
    return { title: title || '', composer: '', bpm: null, meter: 'auto', key: 'auto', res: 'auto', pickup: 'auto', hands: 'auto', split: 60, sens: 0.5, minLen: 8, clean: true, grid: true, simple: false };
  }
  $('#media-file').addEventListener('change', e => {
    const f = e.target.files[0]; if (!f) return;
    state.pick = f; say('#make-msg', '');
    if (state.pickUrl) URL.revokeObjectURL(state.pickUrl);
    state.pickUrl = URL.createObjectURL(f);
    const au = $('#media-preview');
    $('#media-box').hidden = false; $('#range-start').value = 0; $('#range-end').value = '';
    const mb = (f.size / 1048576).toFixed(1);
    $('#media-hint').textContent = f.name + '（' + mb + ' MB）。範囲を空のままにすると最後まで聴き取ります。';
    au.onloadedmetadata = () => { if (isFinite(au.duration) && au.duration > 0) { $('#range-end').value = Math.ceil(au.duration); $('#range-end').max = Math.ceil(au.duration); } };
    au.src = state.pickUrl;
  });
  function progress(label, frac, sub) {
    $('#progress').hidden = label == null;
    if (label == null) return;
    $('#progress-label').textContent = label + (frac != null ? ' ' + Math.round(frac * 100) + '%' : '');
    $('#progress-sub').textContent = sub || '';
    const bar = $('#progress-bar'); bar.classList.toggle('busy', frac == null);
    bar.firstElementChild.style.width = frac == null ? '' : (frac * 100).toFixed(1) + '%';
  }
  const fmtSec = s => s >= 90 ? Math.round(s / 60) + ' 分' : Math.max(5, Math.round(s / 5) * 5) + ' 秒';
  const userErr = m => Object.assign(new Error(m), { user: true });

  // one file of the piano model's weights as plain bytes
  const B64 = (() => { const t = new Uint8Array(256), a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'; for (let i = 0; i < 64; i++) t[a.charCodeAt(i)] = i; return t; })();
  async function shardBytes(name) {
    const src = 'lib/oaf/' + name + '.js';
    try {
      // The file is a script holding one long piece of text. Read as data it leaves nothing behind;
      // run as a script, the browser would keep all of its text for as long as the page lives.
      const r = await fetch(src); if (!r.ok) throw new Error('not found');
      const u = new Uint8Array(await r.arrayBuffer());
      let a = -1, seen = 0; for (let i = 0; i < u.length && seen < 3; i++) if (u[i] === 39) { seen++; a = i; }
      let b = u.length - 1; while (b > a && u[b] !== 39) b--;
      if (seen < 3 || b <= a + 4 || (b - a - 1) % 4) throw new Error('unexpected file');
      let pad = 0; if (u[b - 1] === 61) pad++; if (u[b - 2] === 61) pad++;
      const out = new Uint8Array((b - a - 1) / 4 * 3 - pad); let o = 0;
      for (let i = a + 1; i < b; i += 4) {
        const x = (B64[u[i]] << 18) | (B64[u[i + 1]] << 12) | (B64[u[i + 2]] << 6) | B64[u[i + 3]];
        out[o++] = x >> 16; if (o < out.length) out[o++] = (x >> 8) & 255; if (o < out.length) out[o++] = x & 255;
      }
      return out.buffer;
    } catch (e) {
      // where the page may not read its own files as data: the script route
      await loadScript(src);
      const b64 = window.OAF_SHARDS[name]; delete window.OAF_SHARDS[name];
      const bin = atob(b64), out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out.buffer;
    }
  }

  async function run() {
    const f = state.pick; if (!f || state.busy) return;
    state.busy = true; state.cancel = false; $('#run').disabled = true; say('#make-msg', '');
    try { $('#media-preview').pause(); } catch (e) { /* not playing */ }
    const mode = listenMode(), note = o => work.set(Object.assign({ kind: 'audio', mode }, o));
    try {
      note({ stage: 'decode' });
      progress('ファイルから音を取り出しています', null, '');
      await sleep(30);
      const s0 = Math.max(0, parseFloat($('#range-start').value) || 0), want = parseFloat($('#range-end').value) || 0;
      let src;
      // for MP4 and MOV only the sound of the wanted stretch is read, so the size of the video does not matter
      try { src = await AudioKit.open(f, s0, want, { maxWhole: 400e6 }); }
      catch (e) { throw userErr(e && e.tooBig ? 'このファイルは音だけを取り出せない形式で、まるごと読むには大きすぎます（400 MB まで）。MP4 か MOV の動画にするか、音声だけを書き出してから選んでください。' : 'このファイルの音を読み取れませんでした。MP3・M4A・WAV・MP4 のどれかで試してください。'); }
      const s1 = Math.min(src.total, src.offset + src.buf.duration, want || Infinity);
      if (s1 - s0 < 1) throw userErr('聴き取る範囲が短すぎます。「ここから」「ここまで」を確かめてください。');
      const mono = await AudioKit.toMono(src.buf, s0 - src.offset, s1 - src.offset);
      src = null;                                        // only the mono samples are kept from here on
      let peak = 0; for (let i = 0; i < mono.length; i++) { const a = Math.abs(mono[i]); if (a > peak) peak = a; }
      if (peak < 0.003) throw userErr('この範囲には音が入っていないようです。');
      if (peak < 0.5) { const g = 0.9 / peak; for (let i = 0; i < mono.length; i++) mono[i] *= g; }
      if (state.cancel) throw Object.assign(new Error('cancelled'), { cancelled: true });
      progress('聴き取りの準備をしています', null, '');
      await loadScript('lib/transcriber.js');
      let backend = await window.Transcriber.load();
      const T = window.Transcriber, thorough = mode === 'thorough';
      let raw = null, engine = 'basic';
      // the piano model is too heavy without the graphics chip: such devices keep the lighter method
      if (backend === 'webgl' && T.transcribe && mode !== 'light') {
        try {
          if (!T.pianoReady()) {
            note({ stage: 'model' });
            await loadScript('lib/oaf/weights.js');
            const man = window.OAF_MANIFEST, total = man.reduce((n, g) => n + g.paths.length, 0); let done = 0;
            await T.loadPiano(man, async name => {
              progress('ピアノ用の聴き取りモデルを読み込んでいます', done / total, '初回だけ約 40 MB を読み込みます。');
              const bytes = await shardBytes(name);
              done++; await sleep(0);
              return bytes;
            });
          }
          // the other speeds and sample rates are worked out from the mono samples, a slice at a time
          const getAudio = async (sr, speed) => sr === AudioKit.TARGET && speed === 1 ? mono : AudioKit.resampleAsync(mono, AudioKit.TARGET, sr, speed);
          const t0 = performance.now(), names = thorough ? ['聴き取り 1 回目', '聴き取り 2 回目（半音上げて）', '聴き取り 3 回目（半音下げて）', '音の出だしを細かく合わせています'] : ['聴き取っています', '音の出だしを細かく合わせています'];
          let at = -1;
          raw = await T.transcribe(getAudio, { thorough, shouldCancel: () => state.cancel, onProgress: (stage, p) => { if (stage !== at) { at = stage; note({ stage: 'listen', pass: stage }); } const sec = (performance.now() - t0) / 1000; progress(names[Math.min(stage, names.length - 1)], p, p > 0.03 && p < 1 ? 'あと約 ' + fmtSec(sec / p * (1 - p)) : ''); } });
          engine = 'piano';
        } catch (e) {
          if (e && e.cancelled) throw e;
          raw = null;                                    // model files missing, or the graphics chip gave up: use the lighter method below
        }
      }
      if (!raw) {
        note({ stage: 'listen', pass: 0, light: true });
        const listen = () => {
          const t0 = performance.now();
          return T.infer(mono, p => {
            const sec = (performance.now() - t0) / 1000;
            progress('音を聴き取っています', p, p > 0.04 && p < 1 ? 'あと約 ' + fmtSec(sec / p * (1 - p)) : '');
          }, () => state.cancel);
        };
        try { raw = await listen(); }
        catch (e) {
          if (e && e.cancelled || backend !== 'webgl') throw e;
          progress('別の方式でやり直しています', null, 'この端末の GPU では処理できなかったため、CPU で聴き取ります。');
          backend = await T.useCpu();
          raw = await listen();
        }
      }
      progress('楽譜に起こしています', null, '');
      await sleep(30);
      state.take = { kind: 'audio', raw, backend, engine, thorough: engine === 'piano' && thorough, fileName: f.name, dirty: true, opts: defaultOpts(baseName(f.name)) };
      if (!rebuildTake(true)) { state.take = null; throw userErr('音符を見つけられませんでした。ピアノの音がはっきり入っている範囲で試してください。'); }
      const I = state.take.result.info;
      say('#make-msg', I.count + ' 個の音を聴き取り、' + I.bars + ' 小節の楽譜にしました。合わないところは「採譜の調整」で直せます。' + (engine === 'piano' ? '' : mode === 'light' ? '（「軽い」方式で聴き取りました。）' : '（この端末ではピアノ用の高精度な方式が使えなかったため、軽い方式で聴き取りました。）'), true);
    } catch (e) {
      if (e && e.cancelled) say('#make-msg', '中止しました。');
      else say('#make-msg', e && e.user ? e.message : '処理の途中で止まりました（' + (e && e.message || e) + '）。範囲を短くして試してください。');
    } finally { progress(null); state.busy = false; $('#run').disabled = false; work.clear(); }
  }
  $('#run').addEventListener('click', run);
  $('#cancel').addEventListener('click', () => { state.cancel = true; $('#progress-label').textContent = '中止しています'; });

  function rebuildTake(first) {
    const tk = state.take; if (!tk) return false;
    const o = tk.opts;
    const common = {
      title: o.title, composer: o.composer, meter: o.meter, bpm: o.bpm || null,
      key: o.key === 'auto' ? 'auto' : { fifths: +o.key, minor: !!(tk.auto && tk.auto.key.minor && tk.auto.key.fifths === +o.key) },
      res: o.res === 'auto' ? 'auto' : +o.res, pickup: o.pickup === 'auto' ? 'auto' : +o.pickup,
      split: o.hands === 'auto' ? 'auto' : o.split,
    };
    if (o.simple) { common.maxChord = 3; if (common.res === 'auto' || common.res < 2) common.res = 2; }
    const key = [o.sens, o.minLen, o.clean, o.simple].join('|');
    if (tk.noteKey !== key) { tk.noteKey = key; tk.dirty = true; }
    let res;
    if (tk.kind === 'audio') {
      if (tk.dirty || !tk.notes) {
        // the piano model accepts a note at 0.3 by default; the sensitivity slider (0.5 in the middle) moves that line
        if (tk.engine === 'piano') tk.notes = window.Transcriber.notes(tk.raw, { threshold: Math.max(0.12, Math.min(0.7, 0.3 + (o.sens - 0.5) * 0.6 + (o.simple ? 0.08 : 0))), minLen: Math.max(0, ((o.simple ? Math.max(11, o.minLen) : o.minLen) - 6) * 0.0116) });
        else tk.notes = window.Transcriber.extractNotes(tk.raw, { onsetThresh: o.simple ? Math.min(0.8, o.sens + 0.1) : o.sens, frameThresh: 0.3, minNoteLen: o.simple ? Math.max(11, o.minLen) : o.minLen, clean: o.clean });
        tk.dirty = false;
      }
      res = SK.buildScore(tk.notes, Object.assign(common, { tail: 0.06 }));
    } else if (o.grid) {
      const m = tk.midi;
      res = SK.buildScore(m.notes, Object.assign(common, { metric: true, quarterDur: o.bpm ? 60 / o.bpm : m.quarterDur, fileMeter: m.fileMeter, fileKey: m.fileKey, rhTrack: o.hands === 'auto' ? m.rhTrack : null, legato: false }));
    } else res = SK.buildScore(tk.midi.notes, common);
    if (!res) return false;
    tk.result = res;
    if (!tk.auto || (o.key === 'auto' && o.meter === 'auto')) tk.auto = { key: res.info.key, meter: res.info.meter };
    showScore({ id: 'take', kind: 'abc', abc: res.abc, title: o.title || '無題', composer: o.composer, take: tk, origin: tk.kind, label: tk.kind === 'audio' ? '音から採譜' : 'MIDI から' }, first);
    syncAdjust(first);
    return true;
  }

  const NOTE_JA = ['ド', 'ド♯', 'レ', 'レ♯', 'ミ', 'ファ', 'ファ♯', 'ソ', 'ソ♯', 'ラ', 'ラ♯', 'シ'];
  const noteJa = m => NOTE_JA[m % 12] + (Math.floor(m / 12) - 1) + (m === 60 ? '（中央のド）' : '');
  const RES_JA = { 1: '16分音符', 2: '8分音符', 4: '4分音符' };
  const PICK_JA = { 0: 'なし', 2: '8分音符1つ', 4: '1拍', 6: '1拍半', 8: '2拍', 12: '3拍' };
  (function fillKeys() {
    const s = $('#t-key'); s.append(el('option', { value: 'auto', textContent: '自動' }));
    for (let f = -6; f <= 6; f++) s.append(el('option', { value: String(f), textContent: (f === 0 ? '調号なし' : f > 0 ? '♯ ' + f + 'つ' : '♭ ' + (-f) + 'つ') + '　' + SK.keyNameJa(f, false) + '／' + SK.keyNameJa(f, true) }));
  })();

  function syncAdjust(first) {
    const tk = state.take, o = tk.opts, I = tk.result.info;
    const facts = $('#facts'); facts.textContent = '';
    const midiGrid = tk.kind === 'midi' && o.grid;
    [(I.meter.endsWith('/8') ? '♩.＝' + Math.round(I.bpm * 2 / 3) : '♩＝' + I.bpm), I.meter + ' 拍子', SK.keyNameJa(I.key.fifths, I.key.minor), I.count + ' 音', I.bars + ' 小節']
      .concat(tk.kind === 'audio' ? [tk.engine === 'piano' ? (tk.thorough ? 'じっくり（3回）' : 'はやい（1回）') : '軽い方式'] : [])
      .forEach(t => facts.append(el('span', { className: 'chip', textContent: t })));
    const setAuto = (sel, text) => { const op = $(sel).options[0]; op.textContent = '自動（' + text + '）'; };
    setAuto('#t-meter', I.meter); setAuto('#t-key', SK.keyNameJa(I.key.fifths, I.key.minor));
    setAuto('#t-res', RES_JA[I.res] || I.res); setAuto('#t-pickup', PICK_JA[I.pickup] || (I.pickup / 4) + '拍');
    $('#bpm-label').textContent = 'テンポ ♩＝' + (o.bpm ? '' : '（自動 ' + I.bpm + '）');
    $('#t-bpm').placeholder = String(I.bpm);
    if (first) {
      $('#t-title').value = o.title; $('#t-composer').value = o.composer; $('#t-bpm').value = '';
      ['meter', 'key', 'res', 'pickup', 'hands'].forEach(k => { $('#t-' + k).value = o[k]; });
      $('#t-sens').value = o.sens; $('#t-minlen').value = o.minLen; $('#t-clean').checked = o.clean; $('#t-grid').checked = o.grid; $('#t-simple').checked = o.simple;
      $('#adjust').open = true;
    }
    $('#audio-only').hidden = tk.kind !== 'audio'; $('#midi-only').hidden = tk.kind !== 'midi';
    $('#t-half').disabled = $('#t-double').disabled = midiGrid; $('#t-pickup').disabled = midiGrid;
    $('#split-box').hidden = o.hands !== 'fixed';
    $('#split-label').textContent = 'ここから上を右手にする：' + noteJa(o.split);
    $('#sens-label').textContent = '音の拾い方：' + (o.sens <= 0.4 ? '多めに拾う' : o.sens >= 0.65 ? '確かな音だけ' : '標準');
    $('#minlen-label').textContent = '短い音を除く：' + Math.round(o.minLen * 11.6) + ' ミリ秒未満';
    requestAnimationFrame(() => { drawRoll(); drawSplit(); });
  }

  const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  function fitCanvas(c) {
    const r = c.getBoundingClientRect(), dpr = Math.min(2, window.devicePixelRatio || 1);
    if (!r.width) return null;
    c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
    const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { g, w: r.width, h: r.height };
  }
  function drawRoll() {
    const tk = state.take; if (!tk || !tk.result) return;
    const f = fitCanvas($('#roll')); if (!f) return;
    const { g, w, h } = f, q = tk.result.notes, I = tk.result.info, M = SK.METERS[I.meter];
    let lo = 127, hi = 0; q.forEach(n => { lo = Math.min(lo, n.midi); hi = Math.max(hi, n.midi); });
    lo -= 2; hi += 2;
    const X = p => (p - I.startPos) / (I.endPos - I.startPos) * w, rowH = h / (hi - lo + 1);
    g.clearRect(0, 0, w, h);
    g.strokeStyle = cssVar('--line'); g.lineWidth = 1; g.beginPath();
    const step = Math.max(1, Math.ceil(I.bars / 60));
    for (let p = Math.ceil(I.startPos / M.bar) * M.bar, k = 0; p < I.endPos; p += M.bar, k++) if (k % step === 0) { const x = Math.round(X(p)) + 0.5; g.moveTo(x, 0); g.lineTo(x, h); }
    g.stroke();
    const colR = cssVar('--felt'), colL = cssVar('--brass');
    q.forEach(n => { g.fillStyle = n.staff === 0 ? colR : colL; g.fillRect(X(n.p), h - (n.midi - lo + 1) * rowH, Math.max(1.5, X(n.e) - X(n.p) - 0.6), Math.max(1.5, rowH - 0.4)); });
  }
  // a four-octave keyboard to choose where the hands divide
  const K_LO = 36, K_HI = 84, WHITE = [0, 2, 4, 5, 7, 9, 11];
  const whites = []; for (let m = K_LO; m <= K_HI; m++) if (WHITE.includes(m % 12)) whites.push(m);
  function drawSplit() {
    const tk = state.take; if (!tk || tk.opts.hands !== 'fixed') return;
    const f = fitCanvas($('#splitkeys')); if (!f) return;
    const { g, w, h } = f, kw = w / whites.length, split = tk.opts.split;
    const colR = cssVar('--felt'), colL = cssVar('--brass');
    whites.forEach((m, i) => {
      g.fillStyle = '#F3F0E9'; g.fillRect(i * kw, 0, kw - 1, h - 7);
      g.fillStyle = m >= split ? colR : colL; g.fillRect(i * kw, h - 5, kw - 1, 5);
      if (m % 12 === 0) { g.fillStyle = '#777'; g.font = '9px sans-serif'; g.fillText('C' + (m / 12 - 1), i * kw + 2, h - 10); }
    });
    whites.forEach((m, i) => { if ([0, 2, 5, 7, 9].includes(m % 12) && m < K_HI) { g.fillStyle = '#16181D'; g.fillRect((i + 1) * kw - kw * 0.3, 0, kw * 0.6, (h - 7) * 0.6); } });
    const si = whites.findIndex(m => m >= split);
    g.fillStyle = colR; g.fillRect(Math.max(0, si * kw - 1.5), 0, 3, h);
    $('#splitkeys').setAttribute('aria-valuenow', split); $('#splitkeys').setAttribute('aria-valuetext', noteJa(split));
  }
  const refresh = debounce(() => { if (state.take) rebuildTake(false); }, 160);
  function setSplit(m) { const o = state.take.opts; o.split = Math.max(K_LO + 1, Math.min(K_HI, m)); drawSplit(); $('#split-label').textContent = 'ここから上を右手にする：' + noteJa(o.split); refresh(); }
  $('#splitkeys').addEventListener('pointerdown', e => { if (!state.take) return; const r = e.currentTarget.getBoundingClientRect(); setSplit(whites[Math.max(0, Math.min(whites.length - 1, Math.floor((e.clientX - r.left) / r.width * whites.length)))]); });
  $('#splitkeys').addEventListener('keydown', e => { if (!state.take) return; if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { setSplit(state.take.opts.split - 1); e.preventDefault(); } if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { setSplit(state.take.opts.split + 1); e.preventDefault(); } });
  $('#adjust').addEventListener('toggle', () => requestAnimationFrame(() => { drawRoll(); drawSplit(); }));

  const bind = (id, key, conv, dirty) => $(id).addEventListener(/range|text|number/.test($(id).type) ? 'input' : 'change', e => {
    if (!state.take) return;
    state.take.opts[key] = conv ? conv(e.target) : e.target.value;
    if (dirty) state.take.dirty = true;
    refresh();
  });
  bind('#t-title', 'title'); bind('#t-composer', 'composer');
  bind('#t-bpm', 'bpm', t => { const v = Math.round(+t.value); return v >= 30 && v <= 300 ? v : null; });
  bind('#t-meter', 'meter'); bind('#t-key', 'key'); bind('#t-res', 'res'); bind('#t-pickup', 'pickup'); bind('#t-hands', 'hands');
  bind('#t-sens', 'sens', t => +t.value, true); bind('#t-minlen', 'minLen', t => +t.value, true);
  bind('#t-clean', 'clean', t => t.checked, true); bind('#t-grid', 'grid', t => t.checked); bind('#t-simple', 'simple', t => t.checked);
  const scaleTempo = k => { if (!state.take || !state.take.result) return; const v = Math.max(30, Math.min(300, Math.round(state.take.result.info.bpm * k))); state.take.opts.bpm = v; $('#t-bpm').value = v; refresh(); };
  $('#t-half').addEventListener('click', () => scaleTempo(0.5));
  $('#t-double').addEventListener('click', () => scaleTempo(2));

  // ---------- editing the ABC text ----------
  $('#abc-text').addEventListener('input', debounce(() => {
    const sc = state.score; if (!sc || sc.kind !== 'abc') return;
    sc.abc = $('#abc-text').value; sc.title = field(sc.abc, 'T') || sc.title; sc.composer = field(sc.abc, 'C');
    stopPlay(); clearPages(); renderScreen();
  }, 350));

  // the title box writes the T: line of the score
  $('#title-input').addEventListener('input', debounce(() => {
    const sc = state.score; if (!sc || sc.kind !== 'abc' || sc.origin === 'library') return;
    const t = $('#title-input').value.replace(/[\r\n%]/g, ' ').trim();
    sc.abc = /^T:.*$/m.test(sc.abc) ? sc.abc.replace(/^T:.*$/m, () => 'T:' + t) : sc.abc.replace(/^(X:.*\n)?/, m => (m || '') + 'T:' + t + '\n');
    sc.title = t; $('#abc-text').value = sc.abc; clearPages();
    $('#score-title').textContent = t || '無題';
  }, 250));

  // ---------- A4 pages: PNG and PDF ----------
  const PW = 1654, PH = 2339, MX = 122, MT = 126, MB = 118;      // A4 at 200 dpi, about 15 mm margins
  function clearPages() {
    state.pages.forEach(p => URL.revokeObjectURL(p.url)); state.pages = [];
    $('#pages').hidden = true; $('#pages').textContent = ''; $('#out-actions').hidden = true; say('#out-msg', '');
    $('#out-hint').textContent = '上の「PDF・画像」を押すと、A4 縦の印刷用ページをここに並べます。';
  }
  async function svgImage(svg, scale) {
    const w = parseFloat(svg.getAttribute('width')) || svg.getBoundingClientRect().width;
    const h = parseFloat(svg.getAttribute('height')) || svg.getBoundingClientRect().height;
    const c = svg.cloneNode(true);
    if (!c.getAttribute('viewBox')) c.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    c.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    c.setAttribute('width', Math.round(w * scale)); c.setAttribute('height', Math.round(h * scale));
    c.removeAttribute('style');
    const xml = new XMLSerializer().serializeToString(c).replace(/currentColor/g, '#000000');
    const img = new Image();
    await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('ページの画像化に失敗しました')); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml); });
    return { img, w: Math.round(w * scale), h: Math.round(h * scale) };
  }
  const hiddenHost = w => { const d = el('div'); d.style.cssText = 'position:absolute;left:-30000px;top:0;width:' + w + 'px;color:#000;background:#fff'; document.body.append(d); return d; };
  async function pageOut(canvas) {
    const png = await new Promise(r => canvas.toBlob(r, 'image/png'));
    return { png, jpg: canvas.toDataURL('image/jpeg', 0.9), url: URL.createObjectURL(png) };
  }

  async function abcPages(sc, size) {
    const W0 = { small: 940, normal: 780, large: 640 }[size] || 780;
    const { head, src } = abcForDisplay(sc);
    const title = head.title || sc.title || '', composer = head.composer || '';
    const host = hiddenHost(W0 + 10);
    const lines = [];
    try {
      const tune = drawAbc(host, src, { scale: 1, width: W0, padRight: state.names ? 12 : 6, wrap: () => ({ minSpacing: 1.6, maxSpacing: 2.8, preferredMeasuresPerLine: size === 'large' ? 3 : 4 }) }).tune;
      const k = (PW - 2 * MX) / W0, nums = systemBarNumbers(tune); let n = 0;
      for (const s of host.querySelectorAll('svg')) { const im = await svgImage(s, k); if (s.querySelector('.abcjs-staff')) im.no = nums[n++]; lines.push(im); }
    } finally { host.remove(); }
    if (!lines.length) throw new Error('楽譜が空です');
    try { await Promise.all([document.fonts.load('800 64px "Shippori Mincho B1"', title || 'あ'), document.fonts.load('500 28px "Zen Kaku Gothic New"', composer || 'あ')]); } catch (e) { /* fall back to system fonts */ }
    // lay the systems out on pages
    const headH = (title ? 96 : 0) + (composer ? 46 : 0) + (title || composer ? 26 : 0), GAP = 18;
    const layout = [[]]; let y = MT + headH;
    for (const ln of lines) {
      if (y + ln.h > PH - MB && layout[layout.length - 1].length) { layout.push([]); y = MT; }
      layout[layout.length - 1].push({ ln, y }); y += ln.h + GAP;
    }
    const canvas = el('canvas', { width: PW, height: PH }), g = canvas.getContext('2d'), out = [];
    for (let i = 0; i < layout.length; i++) {
      g.fillStyle = '#fff'; g.fillRect(0, 0, PW, PH); g.fillStyle = '#000';
      if (i === 0) {
        let hy = MT;
        if (title) { g.font = '800 62px "Shippori Mincho B1","Hiragino Mincho ProN","Yu Mincho",serif'; g.textAlign = 'center'; g.textBaseline = 'top'; fitText(g, title, PW / 2, hy, PW - 2 * MX); hy += 96; }
        if (composer) { g.font = '500 28px "Zen Kaku Gothic New","Hiragino Sans","Yu Gothic UI",sans-serif'; g.textAlign = 'right'; g.textBaseline = 'top'; g.fillText(composer, PW - MX, hy); }
      }
      g.font = '400 21px "Zen Kaku Gothic New","Hiragino Sans",sans-serif'; g.textAlign = 'left'; g.textBaseline = 'top';
      for (const it of layout[i]) {
        g.drawImage(it.ln.img, MX, it.y, it.ln.w, it.ln.h);
        if (it.ln.no > 1) { g.fillStyle = '#555'; g.fillText(String(it.ln.no), MX + 2, it.y); g.fillStyle = '#000'; }
      }
      if (layout.length > 1) { g.fillStyle = '#555'; g.font = '400 24px "Zen Kaku Gothic New","Hiragino Sans",sans-serif'; g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.fillText((i + 1) + ' / ' + layout.length, PW / 2, PH - 62); }
      out.push(await pageOut(canvas));
      await sleep(0);
    }
    canvas.width = canvas.height = 1;
    return out;
  }
  function fitText(g, text, x, y, maxW) {
    let size = 62; const base = g.font;
    while (g.measureText(text).width > maxW && size > 30) { size -= 4; g.font = base.replace(/\d+px/, size + 'px'); }
    g.fillText(text, x, y);
  }
  async function xmlPages(sc, size) {
    await loadScript('lib/opensheetmusicdisplay.min.js');
    const host = hiddenHost(1000), out = [];
    try {
      const osmd = new window.opensheetmusicdisplay.OpenSheetMusicDisplay(host, { autoResize: false, backend: 'svg', drawTitle: true, drawPartNames: false, pageFormat: 'A4_P' });
      await osmd.load(sc.xml);
      osmd.zoom = { small: 0.8, normal: 1, large: 1.2 }[size] || 1;
      osmd.render();
      const canvas = el('canvas', { width: PW, height: PH }), g = canvas.getContext('2d');
      for (const s of host.querySelectorAll('svg')) {
        const w = parseFloat(s.getAttribute('width')) || s.getBoundingClientRect().width;
        const im = await svgImage(s, PW / w);
        g.fillStyle = '#fff'; g.fillRect(0, 0, PW, PH); g.drawImage(im.img, 0, 0, im.w, im.h);
        out.push(await pageOut(canvas)); await sleep(0);
      }
      canvas.width = canvas.height = 1;
    } finally { host.remove(); }
    if (!out.length) throw new Error('ページを作れませんでした');
    return out;
  }
  async function makePages() {
    const sc = state.score; if (!sc || state.paging) return;
    state.paging = true; $('#make-pages').disabled = true; clearPages();
    $('#out-hint').textContent = 'ページを作っています…'; $('#out').scrollIntoView({ behavior: 'smooth', block: 'start' });
    await sleep(40);
    try {
      const size = $('#print-size').value;
      const pages = sc.kind === 'xml' ? await xmlPages(sc, size) : await abcPages(sc, size);
      if (state.score !== sc) { pages.forEach(p => URL.revokeObjectURL(p.url)); return; }
      state.pages = pages;
      const box = $('#pages'); box.textContent = '';
      pages.forEach((p, i) => {
        const b = el('button', { className: 'btn small', textContent: '画像を保存', type: 'button' });
        b.addEventListener('click', async () => { const r = await saveFile(fileSafe(outName(sc)) + (pages.length > 1 ? ' ' + (i + 1) : '') + '.png', p.png); say('#out-msg', r.text, r.ok); });
        box.append(el('figure', {}, [el('img', { src: p.url, alt: (i + 1) + ' ページ目', loading: 'lazy' }), el('figcaption', {}, [el('span', { textContent: (i + 1) + ' / ' + pages.length + ' ページ' }), b])]));
      });
      box.hidden = false; $('#out-actions').hidden = false;
      $('#out-hint').textContent = 'A4 縦・' + pages.length + ' ページ。PDF は全ページを 1 つにまとめます。';
      if (inViewer) downloadsP.then(dl => { if (!dl && state.pages === pages) { $('#out-actions').hidden = true; box.querySelectorAll('button').forEach(b => { b.hidden = true; }); say('#out-msg', 'この画面からはファイルを保存できません。ページの画像を長押しして保存するか、ブラウザーで開いてください。'); } });
    } catch (e) { $('#out-hint').textContent = ''; say('#out-msg', 'ページを作れませんでした（' + (e && e.message || e) + '）。'); }
    finally { state.paging = false; $('#make-pages').disabled = false; }
  }
  $('#make-pages').addEventListener('click', makePages);
  $('#print-size').addEventListener('change', () => { if (state.pages.length) makePages(); });

  $('#save-pdf').addEventListener('click', async () => {
    const sc = state.score, pages = state.pages; if (!pages.length) return;
    const b = $('#save-pdf'); b.disabled = true; say('#out-msg', 'PDF を作っています…', true);
    try {
      await loadScript('lib/jspdf.umd.min.js');
      const doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4', orientation: 'portrait', compress: true });
      doc.setProperties({ title: sc.title || '' });
      pages.forEach((p, i) => { if (i) doc.addPage('a4', 'portrait'); doc.addImage(p.jpg, 'JPEG', 0, 0, 210, 297, undefined, 'FAST'); });
      const r = await saveFile(fileSafe(outName(sc)) + '.pdf', doc.output('blob'));
      say('#out-msg', r.text, r.ok);
    } catch (e) { say('#out-msg', 'PDF を作れませんでした（' + (e && e.message || e) + '）。'); }
    finally { b.disabled = false; }
  });

  // .mid is not a type the host will save, so inside Claude the MIDI travels in a zip
  function crc32(u8) { let c, crc = -1; for (let i = 0; i < u8.length; i++) { c = (crc ^ u8[i]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ -1) >>> 0; }
  function zipOne(name, data) {
    const nm = new TextEncoder().encode(name), crc = crc32(data), n = data.length;
    const head = (sig, extra) => { const b = new DataView(new ArrayBuffer(extra)); b.setUint32(0, sig, true); return b; };
    const lf = head(0x04034b50, 30); lf.setUint16(4, 20, true); lf.setUint16(6, 0x0800, true); lf.setUint32(14, crc, true); lf.setUint32(18, n, true); lf.setUint32(22, n, true); lf.setUint16(26, nm.length, true);
    const cd = head(0x02014b50, 46); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true); cd.setUint32(16, crc, true); cd.setUint32(20, n, true); cd.setUint32(24, n, true); cd.setUint16(28, nm.length, true);
    const end = head(0x06054b50, 22); end.setUint16(8, 1, true); end.setUint16(10, 1, true); end.setUint32(12, 46 + nm.length, true); end.setUint32(16, 30 + nm.length + n, true);
    return new Blob([lf, nm, data, cd, nm, end]);
  }
  $('#save-midi').addEventListener('click', async () => {
    const sc = state.score; if (!sc || sc.kind !== 'abc') return;
    try {
      const out = ABCJS.synth.getMidiFile(sc.abc, { midiOutputType: 'binary' });
      const bytes = out && out[0]; if (!bytes || !bytes.length) throw new Error('empty');
      const base = fileSafe(outName(sc));
      const r = inViewer ? await saveFile(base + ' MIDI.zip', zipOne(base + '.mid', bytes)) : await saveFile(base + '.mid', new Blob([bytes]));
      say('#out-msg', r.ok && inViewer ? r.text + ' 中に .mid ファイルが入っています。' : r.text, r.ok);
    } catch (e) { say('#out-msg', 'MIDI を作れませんでした。'); }
  });
  $('#save-abc').addEventListener('click', async () => {
    const sc = state.score; if (!sc || sc.kind !== 'abc') return;
    const r = await saveFile(fileSafe(outName(sc)) + (inViewer ? '.txt' : '.abc'), new Blob([sc.abc], { type: 'text/plain' }));
    say('#out-msg', r.ok ? r.text + ' 「ファイル」タブでまた開けます。' : r.text, r.ok);
  });

  // ---------- start ----------
  renderShelf();
  renderMine();
  openLibrary(ls.get('last', 'twinkle'), false);
  { const cur = lib.rows.find(r => r.btn.getAttribute('aria-current')); if (cur) $('#songs').scrollTop = Math.max(0, cur.li.offsetTop - 84); }

  // ---------- after a reload in the middle of work ----------
  (function recover() {
    const w = work.get(); work.clear();
    if (!w || !w.t || Date.now() - w.t > 20 * 60000) return;
    const why = '（スマートフォンでメモリが足りなくなると起こります。ほかのアプリやタブを閉じると起こりにくくなります）';
    if (w.kind === 'pick' && TABS.includes(w.tab)) {
      showTab(w.tab);
      say('#' + (w.tab === 'make' ? 'make' : w.tab === 'photo' ? 'photo' : 'open') + '-msg', 'ファイルを選んでいる間に、このページが読み込み直されました' + why + '。お手数ですが、もう一度選んでください。' + (w.tab === 'photo' ? 'その場で撮るより、先にカメラで撮っておいた写真をえらぶ方が安定します。' : ''));
    } else if (w.kind === 'photo') {
      showTab('photo');
      if (!w.lite) ls.set('photoLite', true);
      say('#photo-msg', '写真を読み取っている途中で、このページが読み込み直されました' + why + '。' + (w.lite ? '1ページを上半分・下半分に分けて撮るなど、写真を分けて試してください。' : '次からは写真を小さくしてから読み取ります。お手数ですが、もう一度写真をえらんでください。'));
    } else if (w.kind === 'audio') {
      showTab('make');
      let text = '音を取り出している途中で、このページが読み込み直されました' + why + '。もう一度ファイルをえらび、「ここから」「ここまで」で範囲を短くして試してください。';
      if (w.stage === 'model' || w.stage === 'listen') {
        const next = w.light || w.mode === 'light' ? null : w.mode === 'thorough' && w.stage === 'listen' && w.pass >= 1 ? 'quick' : 'light';
        if (next) setListenMode(next);
        text = '聴き取りの途中で、このページが読み込み直されました' + why + '。' + (next ? '聴き取り方を「' + (next === 'quick' ? 'はやい' : '軽い') + '」に切りかえました。お手数ですが、もう一度ファイルをえらんでください。' : 'もう一度ファイルをえらび、「ここから」「ここまで」で範囲を短くして試してください。');
      }
      say('#make-msg', text);
    }
  })();
})();
