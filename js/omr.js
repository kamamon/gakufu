/* Reads printed sheet music from a photo or scan and turns it into ABC.
   Pipeline: clean up the image -> find the staves -> straighten each staff into a strip with a fixed line spacing ->
   find bar lines, stems, note heads, beams, dots, rests, accidentals, clef, key and time signature -> write ABC.
   Everything is plain typed-array code, so it runs in any browser without extra downloads. */
(function (root) {
  'use strict';
  const S = 16;                 // staff-space (distance between two staff lines) in a straightened strip, in pixels
  const MT = 9, MB = 9;         // strip margin above the top line / below the bottom line, in staff-spaces
  const H = (MT + 4 + MB) * S;  // strip height
  const R0 = MT * S;            // row of the top staff line in a strip
  const OMR = {};
  const ENV = typeof process !== 'undefined' && process.env || {}, NOBEAM = !!ENV.NOBEAM, NOLIGHT = !!ENV.NOLIGHT;
  const HEAD_MIN = +(ENV.HEADMIN || 0.9), BIN_K = +(ENV.BINK || 0.885);

  // ---------------------------------------------------------------- image preparation
  function toGray(img) {
    if (img.gray) return img.gray;                                 // the page came in as grey levels already
    const n = img.width * img.height, d = img.data, g = new Uint8Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) { const a = d[j + 3] / 255; g[i] = (0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]) * a + 255 * (1 - a); }
    return g;
  }
  function shrink(g, w, h, f) {                       // area-average by a factor f >= 1
    const W = Math.max(1, Math.round(w / f)), Hh = Math.max(1, Math.round(h / f)), out = new Uint8Array(W * Hh);
    for (let y = 0; y < Hh; y++) {
      const y0 = Math.floor(y * h / Hh), y1 = Math.max(y0 + 1, Math.floor((y + 1) * h / Hh));
      for (let x = 0; x < W; x++) {
        const x0 = Math.floor(x * w / W), x1 = Math.max(x0 + 1, Math.floor((x + 1) * w / W));
        let s = 0; for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) s += g[yy * w + xx];
        out[y * W + x] = s / ((y1 - y0) * (x1 - x0));
      }
    }
    return { g: out, w: W, h: Hh };
  }
  // even out the lighting: divide by the local paper brightness
  function flatten(g, w, h) {
    const b = Math.max(12, Math.round(Math.min(w, h) / 40)), gw = Math.ceil(w / b), gh = Math.ceil(h / b), grid = new Float32Array(gw * gh), hist = new Uint32Array(256);
    for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
      hist.fill(0); let n = 0;
      for (let y = gy * b; y < Math.min(h, gy * b + b); y += 2) for (let x = gx * b; x < Math.min(w, gx * b + b); x += 2) { hist[g[y * w + x]]++; n++; }
      let acc = 0, v = 255; const want = n * 0.15;
      for (v = 255; v > 0; v--) { acc += hist[v]; if (acc >= want) break; }          // 85th percentile = paper
      grid[gy * gw + gx] = Math.max(40, v);
    }
    const sm = new Float32Array(gw * gh);                                              // a dark blob should not dent the paper estimate
    for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
      let mx = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const yy = gy + dy, xx = gx + dx; if (yy >= 0 && yy < gh && xx >= 0 && xx < gw) mx = Math.max(mx, grid[yy * gw + xx]); }
      sm[gy * gw + gx] = mx;
    }
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const fy = Math.min(gh - 1, Math.max(0, (y - b / 2) / b)), y0 = Math.floor(fy), y1 = Math.min(gh - 1, y0 + 1), ty = fy - y0;
      for (let x = 0; x < w; x++) {
        const fx = Math.min(gw - 1, Math.max(0, (x - b / 2) / b)), x0 = Math.floor(fx), x1 = Math.min(gw - 1, x0 + 1), tx = fx - x0;
        const bg = (sm[y0 * gw + x0] * (1 - tx) + sm[y0 * gw + x1] * tx) * (1 - ty) + (sm[y1 * gw + x0] * (1 - tx) + sm[y1 * gw + x1] * tx) * ty;
        const v = g[y * w + x] * 255 / bg; out[y * w + x] = v > 255 ? 255 : v;
      }
    }
    return out;
  }
  // ink = clearly dark, or noticeably darker than its surroundings (keeps thin grey staff lines of a soft photo)
  // Sums over the (2r+1)-square around every pixel, clipped at the page edges, handed out a row at a time:
  // pre[x1] - pre[x0] is the sum over columns x0..x1-1 of the rows in the window. No page-sized table is needed.
  function boxRows(g, w, h, r, each) {
    const col = new Int32Array(w), pre = new Int32Array(w + 1);
    let top = 0, bot = 0;
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      while (bot < y1) { const o = bot * w; for (let x = 0; x < w; x++) col[x] += g[o + x]; bot++; }
      while (top < y0) { const o = top * w; for (let x = 0; x < w; x++) col[x] -= g[o + x]; top++; }
      for (let x = 0; x < w; x++) pre[x + 1] = pre[x] + col[x];
      each(y, y1 - y0, pre);
    }
  }
  function binarize(g, w, h, win) {
    const out = new Uint8Array(w * h), r = Math.max(4, win >> 1);
    boxRows(g, w, h, r, (y, rows, pre) => {
      for (let x = 0; x < w; x++) {
        const v = g[y * w + x];
        if (v < 105) { out[y * w + x] = 1; continue; }
        if (v > 235) continue;
        const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
        if (v < (pre[x1] - pre[x0]) / (rows * (x1 - x0)) * BIN_K) out[y * w + x] = 1;
      }
    });
    return out;
  }
  // most common thickness of horizontal lines and the distance between them, from vertical runs
  function lineStats(bin, w, h) {
    const maxR = Math.min(200, h >> 2), black = new Uint32Array(maxR + 1), pair = new Uint32Array(2 * maxR + 2), step = Math.max(1, Math.floor(w / 400));
    for (let x = 0; x < w; x += step) {
      let y = 0, lastBlack = 0;
      while (y < h) {
        const v = bin[y * w + x]; let e = y; while (e < h && bin[e * w + x] === v) e++;
        const len = e - y;
        if (v) { if (len <= maxR) black[len]++; lastBlack = len; }
        else if (lastBlack && lastBlack <= maxR && len <= maxR && e < h) pair[lastBlack + len]++;       // a line plus the gap below it
        y = e;
      }
    }
    let t = 1; for (let i = 1; i <= maxR; i++) if (black[i] > black[t]) t = i;
    // interline: the commonest (thin run + gap) sum, counting only thin runs
    const pr = new Uint32Array(2 * maxR + 2);
    for (let x = 0; x < w; x += step) {
      let y = 0, lastBlack = 0;
      while (y < h) {
        const v = bin[y * w + x]; let e = y; while (e < h && bin[e * w + x] === v) e++;
        const len = e - y;
        if (v) lastBlack = len; else if (lastBlack && lastBlack <= 2 * t + 1 && len > 2 * t && len <= maxR && e < h) pr[lastBlack + len]++;
        y = e;
      }
    }
    let il = 0; for (let i = 5; i < pr.length - 1; i++) if (pr[i - 1] + pr[i] + pr[i + 1] > (il ? pr[il - 1] + pr[il] + pr[il + 1] : 0)) il = i;
    return { thick: t, interline: il };
  }
  // pixels that belong to thin horizontal strokes (candidate staff-line pixels)
  function thinMap(bin, w, h, maxT) {
    const out = new Uint8Array(w * h);
    for (let x = 0; x < w; x++) {
      let y = 0;
      while (y < h) {
        if (!bin[y * w + x]) { y++; continue; }
        let e = y; while (e < h && bin[e * w + x]) e++;
        if (e - y <= maxT) for (let k = y; k < e; k++) out[k * w + x] = 1;
        y = e;
      }
    }
    return out;
  }
  // skew of the staff lines in degrees (positive = lines go down to the right)
  function skewAngle(thin, w, h) {
    const xs = [], ys = [], st = Math.max(1, Math.round(Math.sqrt(w * h / 250000)));
    for (let y = 0; y < h; y += st) for (let x = 0; x < w; x += st) if (thin[y * w + x]) { xs.push(x); ys.push(y); }
    if (xs.length < 200) return 0;
    const bins = new Float32Array(Math.ceil((h + w) / st) + 4);
    const energy = deg => {
      const k = Math.tan(deg * Math.PI / 180); bins.fill(0);
      const off = w * Math.abs(k) + 1;
      for (let i = 0; i < xs.length; i++) bins[Math.round((ys[i] - xs[i] * k + off) / st)]++;
      let e = 0; for (let i = 0; i < bins.length; i++) e += bins[i] * bins[i];
      return e;
    };
    let best = 0, be = -1;
    for (let a = -12; a <= 12; a += 1) { const e = energy(a); if (e > be) { be = e; best = a; } }
    for (const stp of [0.25, 0.05]) { const c = best; for (let a = c - 4 * stp; a <= c + 4 * stp + 1e-9; a += stp) { const e = energy(a); if (e > be) { be = e; best = a; } } }
    return best;
  }
  function rotate(g, w, h, deg) {
    const out = new Uint8Array(w * h).fill(255), c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180), cx = w / 2, cy = h / 2;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const sx = cx + (x - cx) * c - (y - cy) * s, sy = cy + (x - cx) * s + (y - cy) * c;
      const x0 = Math.floor(sx), y0 = Math.floor(sy);
      if (x0 < 0 || y0 < 0 || x0 >= w - 1 || y0 >= h - 1) continue;
      const tx = sx - x0, ty = sy - y0, i = y0 * w + x0;
      out[y * w + x] = (g[i] * (1 - tx) + g[i + 1] * tx) * (1 - ty) + (g[i + w] * (1 - tx) + g[i + w + 1] * tx) * ty;
    }
    return out;
  }
  function turn90(g, w, h) {                           // rotate a quarter turn clockwise
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[x * h + (h - 1 - y)] = g[y * w + x];
    return { g: out, w: h, h: w };
  }

  // ---------------------------------------------------------------- staves
  // Works strip by strip, so staves may be slightly tilted or bent.
  function findStaves(thin, w, h, il, thick) {
    const sw = Math.max(24, Math.round(il * 4)), step = sw >> 1, nStrip = Math.max(1, Math.floor((w - sw) / step) + 1);
    const groups = [];
    const prof = new Float32Array(h);
    for (let k = 0; k < nStrip; k++) {
      const x0 = k * step; prof.fill(0);
      for (let y = 0; y < h; y++) { let s = 0; const o = y * w + x0; for (let x = 0; x < sw; x++) s += thin[o + x]; prof[y] = s; }
      const peaks = [], need = sw * 0.42;
      for (let y = 1; y < h - 1; y++) {
        if (prof[y] < need) continue;
        let e = y, sum = 0, wsum = 0; while (e < h && prof[e] >= need) { sum += prof[e] * e; wsum += prof[e]; e++; }
        if (e - y <= thick * 3 + 2) peaks.push(sum / wsum);
        y = e;
      }
      // five peaks at an even spacing close to the interline
      const used = new Uint8Array(peaks.length);
      for (let i = 0; i + 4 < peaks.length; i++) {
        if (used[i]) continue;
        const ys = [peaks[i]]; let j = i, ok = true; const idx = [i];
        for (let n = 1; n < 5 && ok; n++) {
          const sp = n > 1 ? (ys[n - 1] - ys[0]) / (n - 1) : il, want = ys[n - 1] + sp; let found = -1;
          for (let q = j + 1; q < peaks.length && peaks[q] <= want + il * 0.25; q++) if (Math.abs(peaks[q] - want) <= Math.max(1.5, il * 0.2)) { if (found < 0 || Math.abs(peaks[q] - want) < Math.abs(peaks[found] - want)) found = q; }
          if (found < 0) ok = false; else { ys.push(peaks[found]); idx.push(found); j = found; }
        }
        if (!ok) continue;
        const sp = (ys[4] - ys[0]) / 4;
        if (sp < il * 0.8 || sp > il * 1.25) continue;
        idx.forEach(q => { used[q] = 1; });
        groups.push({ k, x: x0 + sw / 2, ys, sp });
      }
    }
    // chain the groups from strip to strip
    const staves = [];
    groups.sort((a, b) => a.k - b.k || a.ys[0] - b.ys[0]);
    for (const g of groups) {
      let best = null, bd = 1e9;
      for (const s of staves) {
        const last = s.pts[s.pts.length - 1], dk = g.k - last.k;
        if (dk < 1 || dk > 6) continue;
        const d = Math.abs(g.ys[2] - last.ys[2]);
        if (d <= il * (0.3 + 0.12 * dk) && d < bd) { bd = d; best = s; }
      }
      if (best) best.pts.push(g); else staves.push({ pts: [g] });
    }
    // a staff whose lines are hidden for a stretch (a slur or beam lying on a line) comes out in pieces: join them
    staves.sort((a, b) => a.pts[0].k - b.pts[0].k);
    for (let i = 0; i < staves.length; i++) for (let j = i + 1; j < staves.length; j++) {
      const A = staves[i], B = staves[j]; if (!A || !B) continue;
      const a = A.pts[A.pts.length - 1], b = B.pts[0];
      if (b.k > a.k && Math.abs(b.ys[2] - a.ys[2]) <= il * 0.5 + 0.02 * (b.x - a.x)) { A.pts = A.pts.concat(B.pts); staves[j] = null; }
    }
    const out = staves.filter(s => s && s.pts.length >= 4);
    for (const s of out) {
      s.sp = s.pts.reduce((a, p) => a + p.sp, 0) / s.pts.length;
      s.y = s.pts.reduce((a, p) => a + p.ys[2], 0) / s.pts.length;
      s.xa = s.pts[0].x - sw / 2; s.xb = s.pts[s.pts.length - 1].x + sw / 2;
    }
    out.sort((a, b) => a.y - b.y);
    // drop a "staff" that sits inside another one (five lyrics underlines, a table, ...)
    const res = [];
    for (const s of out) { const prev = res[res.length - 1]; if (prev && s.y - prev.y < 4.5 * il) { if (s.pts.length > prev.pts.length) res[res.length - 1] = s; } else res.push(s); }
    return res;
  }
  // y of staff line i (0 = top) at column x
  function lineAt(staff, i, x) {
    const p = staff.pts; let a = 0;
    if (x <= p[0].x) a = 0; else if (x >= p[p.length - 1].x) a = Math.max(0, p.length - 2);
    else { let lo = 0, hi = p.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p[m].x <= x) lo = m; else hi = m; } a = lo; }
    if (p.length === 1) return p[0].ys[i];
    const A = p[a], B = p[a + 1], t = (x - A.x) / (B.x - A.x);
    return A.ys[i] + (B.ys[i] - A.ys[i]) * Math.max(-0.5, Math.min(1.5, t));
  }
  // follow the lines outwards to where the staff really begins and ends
  function staffExtent(staff, thin, w, h, bin) {
    // a line counts as present where there is ink on it, even if something lies across it; at least two must be bare lines
    const probe = x => { let hit = 0, bare = 0; for (let i = 0; i < 5; i++) { const y = Math.round(lineAt(staff, i, x)); let f = 0, t = 0; for (let dy = -1; dy <= 1; dy++) { const yy = y + dy; if (yy < 0 || yy >= h) continue; for (let dx = 0; dx < 4; dx++) if (x + dx < w) { if (bin[yy * w + x + dx]) f = 1; if (thin[yy * w + x + dx]) t = 1; } } hit += f; bare += t; } return hit >= 4 && bare >= 2; };
    let xa = Math.round(staff.xa), xb = Math.round(staff.xb), miss = 0;
    for (let x = xa; x >= 0; x -= 4) { if (probe(x)) { xa = x; miss = 0; } else if (++miss > 3) break; }
    miss = 0;
    for (let x = xb; x < w - 4; x += 4) { if (probe(x)) { xb = x + 4; miss = 0; } else if (++miss > 3) break; }
    staff.xa = xa; staff.xb = xb;
  }
  // resample a staff so its lines are horizontal, S pixels apart. lean(u) gives how far upright strokes lean
  // (pixels sideways per pixel down) at strip column u; it is taken out as well.
  function resample(staff, bin, w, h, lean, flat) {
    const k = staff.sp / S, padX = 2 * S, W = Math.ceil((staff.xb - staff.xa) / k) + 2 * padX, out = new Uint8Array(W * H), mid = R0 + 2 * S;
    const grey = flat ? new Uint8Array(W * H).fill(255) : null;
    for (let u = 0; u < W; u++) {
      const sl = lean ? lean(u) : 0;
      for (let v = 0; v < H; v++) {
        const x = staff.xa + (u + sl * (v - mid) - padX) * k;
        if (x < 0 || x >= w - 1) continue;
        const top = lineAt(staff, 0, x), sp = (lineAt(staff, 4, x) - top) / 4, x0 = Math.floor(x), tx = x - x0;
        const y = top + (v / S - MT) * sp;
        if (y < 0 || y >= h - 1) continue;
        const y0 = Math.floor(y), ty = y - y0, i = y0 * w + x0;
        const val = (bin[i] * (1 - tx) + bin[i + 1] * tx) * (1 - ty) + (bin[i + w] * (1 - tx) + bin[i + w + 1] * tx) * ty;
        if (val >= 0.5) out[v * W + u] = 1;
        if (grey) grey[v * W + u] = (flat[i] * (1 - tx) + flat[i + 1] * tx) * (1 - ty) + (flat[i + w] * (1 - tx) + flat[i + w + 1] * tx) * ty;
      }
    }
    return { b: out, g: grey, W, k, padX };
  }
  // In a photo taken at an angle, stems and bar lines lean. Find the lean that makes the columns sharpest, window by window.
  function leanOf(strip) {
    const { b, W } = strip, win = 26 * S, step = 13 * S, mid = R0 + 2 * S, y0 = R0 - 2 * S, y1 = R0 + 6 * S, pts = [];
    for (let u0 = 0; u0 < W; u0 += step) {
      const u1 = Math.min(W, u0 + win), xs = [], ys = [];
      for (let v = y0; v < y1; v++) for (let u = u0; u < u1; u++) if (b[v * W + u]) { xs.push(u - u0); ys.push(v - mid); }
      if (xs.length < 200) { if (u1 >= W) break; continue; }
      const hist = new Float32Array(u1 - u0 + 4 * S);
      let best = 0, be = -1;
      for (let q = -0.26; q <= 0.2601; q += 0.013) {
        hist.fill(0);
        for (let i = 0; i < xs.length; i++) hist[Math.round(xs[i] - q * ys[i] + 2 * S)]++;
        let e = 0; for (let i = 0; i < hist.length; i++) e += hist[i] * hist[i];
        if (e > be * 1.0005) { be = e; best = q; }
      }
      pts.push({ u: (u0 + u1) / 2, q: best });
      if (u1 >= W) break;
    }
    if (!pts.length) return null;
    const sm = pts.map((p, i) => { const a = [pts[Math.max(0, i - 1)].q, p.q, pts[Math.min(pts.length - 1, i + 1)].q].sort((x, y) => x - y); return { u: p.u, q: a[1] }; });   // median of three
    if (sm.every(p => Math.abs(p.q) < 0.02)) return null;
    return u => { if (u <= sm[0].u) return sm[0].q; if (u >= sm[sm.length - 1].u) return sm[sm.length - 1].q; let i = 0; while (sm[i + 1].u < u) i++; const t = (u - sm[i].u) / (sm[i + 1].u - sm[i].u); return sm[i].q + (sm[i + 1].q - sm[i].q) * t; };
  }
  function straighten(staff, bin, w, h, flat) {
    const first = resample(staff, bin, w, h, null, null), lean = leanOf(first);
    return resample(staff, bin, w, h, lean, flat);
  }

  function enlarge(g, w, h, f) {                      // bilinear, for small images
    const W = Math.round(w * f), Hh = Math.round(h * f), out = new Uint8Array(W * Hh);
    for (let y = 0; y < Hh; y++) {
      const sy = Math.min(h - 1.001, y / f), y0 = Math.floor(sy), ty = sy - y0;
      for (let x = 0; x < W; x++) {
        const sx = Math.min(w - 1.001, x / f), x0 = Math.floor(sx), tx = sx - x0, i = y0 * w + x0;
        out[y * W + x] = (g[i] * (1 - tx) + g[i + 1] * tx) * (1 - ty) + (g[i + w] * (1 - tx) + g[i + w + 1] * tx) * ty;
      }
    }
    return { g: out, w: W, h: Hh };
  }
  // a soft photo: put back some of the contrast of thin lines (unsharp mask with a box blur)
  function sharpen(g, w, h, r, amount) {
    const out = new Uint8Array(w * h);
    boxRows(g, w, h, r, (y, rows, pre) => {
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), m = (pre[x1] - pre[x0]) / (rows * (x1 - x0));
        const v = g[y * w + x] + amount * (g[y * w + x] - m); out[y * w + x] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    });
    return out;
  }
  const WORK = 20;                                    // staff-space, in pixels, that the page is brought to before reading
  // image -> flat grey page, ink mask, staves with straightened strips
  function locate(img) {
    const g0 = toGray(img), w0 = img.width, h0 = img.height;
    // how soft the picture is: half-grey pixels for every dark one (a clean rendering has about one, a blurred small picture many)
    let dark = 0, grey = 0; for (let i = 0; i < g0.length; i += 3) { const v = g0[i]; if (v < 90) dark++; else if (v < 190) grey++; }
    const softness = grey / Math.max(1, dark);
    let best = null;
    for (let turn = 0; turn < 2 && !best; turn++) {
      let src = { g: g0, w: w0, h: h0 };
      if (turn) src = turn90(g0, w0, h0);
      // a quick look at reduced size tells how big the staves are
      const pf = Math.max(1, Math.max(src.w, src.h) / 1500), pr = pf > 1 ? shrink(src.g, src.w, src.h, pf) : src;
      const pst = lineStats(binarize(flatten(pr.g, pr.w, pr.h), pr.w, pr.h, Math.round(Math.min(pr.w, pr.h) / 30)), pr.w, pr.h);
      if (pst.interline < 4) continue;
      const il0 = pst.interline * (src.w / pr.w), f = il0 / WORK;
      let cur = src;
      if (f > 1.12) cur = shrink(src.g, src.w, src.h, f); else if (f < 0.6) cur = enlarge(src.g, src.w, src.h, Math.min(2.5, 1 / f));
      let { g, w, h } = cur;
      let flat = flatten(g, w, h), bin = binarize(flat, w, h, Math.round(Math.min(w, h) / 30));
      let st = lineStats(bin, w, h);
      if (st.interline < 6) continue;
      if (st.thick < st.interline / 12) {                         // lines came out hair-thin: the picture is soft
        const f2 = sharpen(flat, w, h, Math.max(2, Math.round(st.interline / 7)), 1.6), b2 = binarize(f2, w, h, Math.round(Math.min(w, h) / 30)), s2 = lineStats(b2, w, h);
        if (Math.abs(s2.interline - st.interline) <= 0.15 * st.interline) { flat = f2; bin = b2; st = s2; }       // (a grainy picture only gets worse: keep the original then)
      }
      let thin = thinMap(bin, w, h, Math.max(2, Math.round(st.thick * 1.8) + 1));
      const ang = skewAngle(thin, w, h);
      if (Math.abs(ang) > 0.2) {
        flat = rotate(flat, w, h, ang); bin = binarize(flat, w, h, Math.round(Math.min(w, h) / 30)); st = lineStats(bin, w, h);
        thin = thinMap(bin, w, h, Math.max(2, Math.round(st.thick * 1.8) + 1));
      }
      const staves = findStaves(thin, w, h, st.interline, st.thick);
      if (!staves.length) continue;
      staves.forEach(s => staffExtent(s, thin, w, h, bin));
      best = { w, h, bin, flat, thin, staves, interline: st.interline, thick: st.thick, angle: ang, turned: turn, grown: f < 0.6 ? Math.min(2.5, 1 / f) : 1 };
    }
    if (!best) return null;
    for (const s of best.staves) { s.strip = straighten(s, best.bin, best.w, best.h, best.flat); s.strip.blurred = best.grown > 1.2 && softness >= 2.5; }
    best.bin = best.flat = best.thin = null;                       // the strips carry everything from here on
    return best;
  }
  OMR.locate = locate; OMR._sharpen = sharpen;

  // ---------------------------------------------------------------- symbols on one straightened staff
  const px = v => Math.round(v * S);
  function ellipse(a, b, tilt) {                      // pixel offsets inside an ellipse with half-axes a, b (pixels), tilted counter-clockwise
    const pts = [], c = Math.cos(tilt || 0), s = Math.sin(tilt || 0), r = Math.ceil(Math.max(a, b));
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const u = dx * c - dy * s, v = dx * s + dy * c; if (u * u / (a * a) + v * v / (b * b) <= 1) pts.push(dx, dy); }
    return pts;
  }
  const HEAD = ellipse(0.52 * S, 0.37 * S, 0.35), WHOLE = ellipse(0.7 * S, 0.42 * S, 0), CORE = ellipse(0.24 * S, 0.13 * S, 0.35);
  function frac(img, W, cx, cy, pts) {
    let n = 0, t = 0;
    for (let i = 0; i < pts.length; i += 2) { const x = cx + pts[i], y = cy + pts[i + 1]; if (x < 0 || x >= W || y < 0 || y >= H) continue; t++; n += img[y * W + x]; }
    return t ? n / t : 0;
  }

  function analyze(strip, opt) {
    const b = strip.b, W = strip.W, n = Uint8Array.from(b), dbg = opt && opt.probe;
    // --- take the staff lines out (only where nothing crosses them)
    const LT = px(0.32);
    for (let i = 0; i < 5; i++) {
      const r = R0 + i * S;
      for (let x = 0; x < W; x++) {
        let y = -1; for (const d of [0, -1, 1, -2, 2]) if (b[(r + d) * W + x]) { y = r + d; break; }
        if (y < 0) continue;
        let a = y, e = y; while (a > 0 && b[(a - 1) * W + x]) a--; while (e < H - 1 && b[(e + 1) * W + x]) e++;
        if (e - a + 1 <= LT) for (let k = a; k <= e; k++) n[k * W + x] = 0;
      }
    }
    // --- small enclosed white areas are the insides of hollow note heads: fill them, and remember where they were
    const fb = Uint8Array.from(b), holeMask = new Uint8Array(W * H), holes = [];
    {
      const seen = new Uint8Array(W * H), CAP = Math.round(0.55 * S * S), q = new Int32Array(CAP + 8);
      for (let i0 = 0; i0 < W * H; i0++) {
        if (b[i0] || seen[i0]) continue;
        let head = 0, tail = 0, big = false, x0 = W, x1 = 0, y0 = H, y1 = 0, sx = 0, sy = 0;
        q[tail++] = i0; seen[i0] = 1;
        while (head < tail) {
          const i = q[head++], x = i % W, y = (i - x) / W;
          if (x === 0 || y === 0 || x === W - 1 || y === H - 1) big = true;
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; sx += x; sy += y;
          for (const j of [i - 1, i + 1, i - W, i + W]) {
            if (j < 0 || j >= W * H || b[j]) continue;
            if (seen[j] === 2) { big = true; continue; }
            if (seen[j]) continue;
            if (tail >= CAP) { big = true; continue; }
            seen[j] = 1; q[tail++] = j;
          }
        }
        if (big || x1 - x0 > 1.25 * S || y1 - y0 > 0.9 * S) { for (let k = 0; k < tail; k++) seen[q[k]] = 2; continue; }
        if (tail < 3) continue;
        for (let k = 0; k < tail; k++) { fb[q[k]] = 1; holeMask[q[k]] = 1; }
        holes.push({ x: sx / tail, y: sy / tail, size: tail, x0, x1, y0, y1 });
      }
    }
    const hw = (x, y) => { if (!n[y * W + x]) return 0; let a = x, e = x; while (a > 0 && n[y * W + a - 1]) a--; while (e < W - 1 && n[y * W + e + 1]) e++; return e - a + 1; };   // horizontal ink width through a pixel
    // --- long vertical runs: stems and bar lines
    const MINV = px(1.5), cols = [];
    for (let x = 0; x < W; x++) {
      let y = 0;
      while (y < H) {
        if (!n[y * W + x]) { y++; continue; }
        // a faint stem may have a pixel or two missing: carry on across such a gap
        let e = y; for (;;) { while (e < H && n[e * W + x]) e++; if (e + 2 < H && (n[(e + 1) * W + x] || n[(e + 2) * W + x]) && e - y >= 4) { e += n[(e + 1) * W + x] ? 1 : 2; continue; } break; }
        if (e - y >= MINV) cols.push({ x, a: y, e: e - 1 });
        y = e;
      }
    }
    const lines = [];                                    // merge neighbouring columns
    for (const c of cols) {
      const l = lines.find(l => c.x - l.x1 <= 1 && c.a <= l.e && c.e >= l.a);
      if (l) { l.x1 = c.x; l.cols.push(c); l.a = Math.min(l.a, c.a); l.e = Math.max(l.e, c.e); } else lines.push({ x0: c.x, x1: c.x, a: c.a, e: c.e, cols: [c] });
    }
    const TOP = R0, BOT = R0 + 4 * S, bars = [], stems = [];
    for (const l of lines) {
      const wd = l.x1 - l.x0 + 1;
      const best = l.cols.reduce((m, c) => (c.e - c.a > m.e - m.a ? c : m), l.cols[0]);
      // a line that leans a little passes from one column to the next: follow it through the neighbouring columns
      let a = best.a, e = best.e, grown = true;
      while (grown) { grown = false; for (const c of l.cols) if (Math.abs(c.x - best.x) <= 3 && (c.a < a || c.e > e) && c.a <= e + 2 && c.e >= a - 2) { a = Math.min(a, c.a); e = Math.max(e, c.e); grown = true; } }
      const x = wd <= 3 ? Math.round((l.x0 + l.x1) / 2) : best.x;
      let thinRows = 0; for (let y = a; y <= e; y++) { let w0 = 99; for (let dx = -2; dx <= 2; dx++) { const xx = best.x + dx; if (xx >= 0 && xx < W && n[y * W + xx]) { w0 = Math.min(w0, hw(xx, y)); } } if (w0 <= px(0.4)) thinRows++; }
      const spansStaff = a <= TOP + 2 && e >= BOT - 2;
      if (e - a + 1 >= px(1.9) && spansStaff && wd <= px(0.85)) {
        // a bar line starts and ends on the outer staff lines (or runs on to the next staff); a stem carries a note head
        const upClean = a >= TOP - px(0.35) || a <= 2 || TOP - a >= px(4.5), dnClean = e <= BOT + px(0.35) || e >= H - 3 || e - BOT >= px(4.5);
        if (upClean && dnClean && thinRows >= (e - a) * 0.8 || wd > px(0.4)) { bars.push({ x, x0: l.x0, x1: l.x1, thick: wd > px(0.4), up: a <= 2 || TOP - a >= px(4.5), down: e >= H - 3 || e - BOT >= px(4.5) }); continue; }
      }
      if (thinRows >= px(1.2)) stems.push({ x: best.x, x0: Math.max(l.x0, best.x - 3), x1: Math.min(l.x1, best.x + 3), a, e, short: e - a + 1 < px(1.9) });
    }
    // two thin vertical strokes side by side are a sharp or a natural, not stems
    for (const a of stems) for (const c of stems) {
      if (a === c || c.x <= a.x || c.x - a.x > px(0.8) || c.x - a.x < px(0.25)) continue;
      const lo = Math.max(a.a, c.a), hi = Math.min(a.e, c.e), short = Math.min(a.e - a.a, c.e - c.a);
      if (hi - lo < 0.35 * short || Math.max(a.e - a.a, c.e - c.a) > px(3.6)) continue;
      let bridge = 0;                                   // the two slanted bars of the sign join the strokes
      for (let y = lo; y <= hi; y++) { let all = true; for (let x = a.x; x <= c.x; x++) if (!n[y * W + x]) { all = false; break; } if (all) bridge++; }
      if (bridge >= px(0.3)) { a.acc = true; c.acc = true; }
    }
    // --- note heads on stems
    const yOf = p => R0 + p * S / 2;
    const headAt = (cx, p) => { let m = 0, my = 0; for (let d = -1; d <= 1; d++) { const f = frac(fb, W, cx, Math.round(yOf(p)) + d, HEAD); if (f > m) { m = f; my = d; } } return [m, my]; };
    // beams and flags at one end of a stem: how many, and how far the stack of beams reaches along the stem
    // stop: where this stem's own note heads begin. Engravers shorten the stems of chords and of beamed notes, and a
    // head that close to the tip must not be taken for a beam or a flag.
    const scanEnd = (st, top, stop) => {
      let count = 0, depth = 0, beam = false;
      let lo = top ? Math.max(0, st.a - px(0.6)) : Math.max(0, st.e - px(2.6)), hi = top ? Math.min(H - 1, st.a + px(2.6)) : Math.min(H - 1, st.e + px(0.6));
      if (stop != null) { if (top) hi = Math.min(hi, Math.round(stop)); else lo = Math.max(lo, Math.round(stop)); }
      for (const side of [-1, 1]) for (const d of [px(0.22), px(0.4)]) {
        const xs = (side < 0 ? st.x0 : st.x1) + side * d; if (xs < 0 || xs >= W) continue;
        let c = 0, dp = 0, bm = false;
        for (let y = lo; y <= hi; y++) {
          if (!n[y * W + xs]) continue;
          let e = y; while (e <= hi && n[e * W + xs]) e++;
          const mid = (y + e - 1) >> 1; let joined = true;
          for (let xx = Math.min(xs, st.x); xx <= Math.max(xs, st.x); xx++) if (!n[mid * W + xx] && !n[(mid - 1) * W + xx] && !n[(mid + 1) * W + xx]) { joined = false; break; }
          if (joined && e - y >= 3 && e - y <= px(2.4)) {
            // one beam is half a staff-space thick; a thicker bar that carries on sideways is two or three beams run together
            let far = true; for (const yy of [y + 1, e - 2]) { let x = xs, run = 0; while (x >= 0 && x < W && n[yy * W + x] && run < px(1.3)) { x += side; run++; } if (run < px(1.2)) far = false; }
            const k = far && e - y >= px(0.95) ? (e - y >= px(1.75) ? 3 : 2) : (e - y <= px(1.5) ? 1 : 0);
            if (k) {
              c += k;
              let x = xs, run = 0; while (x >= 0 && x < W && n[mid * W + x] && run < px(1.8)) { x += side; run++; }     // longer than any note head: a real beam
              if (run >= px(1.7)) { bm = true; dp = Math.max(dp, top ? e - st.a : st.e - y); }
            }
          }
          y = e;
        }
        if (c > count) count = c; if (bm) { beam = true; depth = Math.max(depth, dp); }
      }
      return { count, depth, beam };
    };
    // ink hanging on the right of the stem near its free end (flags): flood from the stem, staying clear of the heads
    const flagMass = (st, top, headY) => {
      const y0 = top ? Math.max(0, st.a - px(0.3)) : Math.max(headY + px(0.8), st.e - px(3.2)), y1 = top ? Math.min(headY - px(0.8), st.a + px(3.2)) : Math.min(H - 1, st.e + px(0.3));
      const x0 = st.x1 + 1, x1 = Math.min(W - 1, st.x1 + px(1.5)), ww = x1 - x0 + 1, hh = y1 - y0 + 1;
      if (ww <= 0 || hh <= 0) return { mass: 0, span: 0 };
      const seen = new Uint8Array(ww * hh), stack = [];
      for (let y = y0; y <= y1; y++) if (n[y * W + x0]) { seen[(y - y0) * ww] = 1; stack.push(x0, y); }
      let mass = 0, lo = H, hi = 0, far = 0;
      while (stack.length) {
        const y = stack.pop(), x = stack.pop(); mass++; if (y < lo) lo = y; if (y > hi) hi = y; if (x - x0 > far) far = x - x0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy; if (xx < x0 || xx > x1 || yy < y0 || yy > y1) continue; const k = (yy - y0) * ww + xx - x0; if (!seen[k] && n[yy * W + xx]) { seen[k] = 1; stack.push(xx, yy); } }
      }
      // how many separate tails a vertical line meets at a few distances from the stem
      const cross = [0.25, 0.4, 0.55, 0.7, 0.85].map(d => { const xx = px(d); if (xx >= ww) return 0; let c = 0, inRun = false; for (let y = 0; y < hh; y++) { const v = seen[y * ww + xx]; if (v && !inRun) c++; inRun = !!v; } return c; });
      return { mass: mass / (S * S), span: mass ? (hi - lo + 1) / S : 0, far: far / S, cross };
    };
    // how light the middle of a head is, between ink (0) and paper (1)
    const G = strip.g;
    const light = (cx, cy) => {
      if (!G) return 0;
      let best = 0;
      for (const oy of [0, -px(0.2), px(0.2)]) { let sum = 0, cnt = 0; for (let i = 0; i < CORE.length; i += 2) { const x = cx + CORE[i], y = cy + oy + CORE[i + 1]; if (x < 0 || x >= W || y < 0 || y >= H) continue; sum += G[y * W + x]; cnt++; } if (cnt) best = Math.max(best, sum / cnt); }
      let dark = 255; for (let i = 0; i < HEAD.length; i += 2) { const x = cx + HEAD[i], y = cy + HEAD[i + 1]; if (x >= 0 && x < W && y >= 0 && y < H && G[y * W + x] < dark) dark = G[y * W + x]; }
      return Math.max(0, (best - dark) / Math.max(40, 250 - dark));
    };
    // a beam: a bar of even thickness that runs on sideways well past the width of a head
    const beamLike = (st, side, cy) => {
      const edge = side < 0 ? st.x0 : st.x1, thick = (x, im) => { if (x < 0 || x >= W || !im[cy * W + x]) return 0; let a = cy, e = cy; while (a > 0 && im[(a - 1) * W + x] && cy - a < 2 * S) a--; while (e < H - 1 && im[(e + 1) * W + x] && e - cy < 2 * S) e++; return e - a + 1; };
      let run = 0, x = edge + side; while (x >= 0 && x < W && fb[cy * W + x] && run < px(1.9)) { x += side; run++; }
      if (run < px(1.55)) return false;
      const t1 = thick(edge + side * px(0.6), fb), t2 = thick(edge + side * px(1.45), n);          // (a sharp or flat touching a head is not solid there)
      if (t1 > px(1.6) || t2 > px(1.6)) return false;      // taller than any beam: two heads a third apart, or the upright stroke of a sharp that touches the head
      return t1 > 0 && t2 >= px(0.3) && Math.abs(t2 - t1) <= 0.35 * t1;
    };
    const notes = [];
    for (const st of stems) {
      if (st.acc || st.short) continue;
      const endTop = scanEnd(st, true), endBot = scanEnd(st, false);
      const found = [];
      for (const side of [-1, 1]) {
        const pLo = Math.ceil((st.a - R0) / (S / 2)) - 1, pHi = Math.floor((st.e - R0) / (S / 2)) + 1;
        for (let p = pLo; p <= pHi; p++) {
          let bf = 0, bx = 0, by = 0;
          for (let dx = px(0.45); dx <= px(0.8); dx++) {
            const cx = (side < 0 ? st.x0 : st.x1) + side * dx;
            const [f, d] = headAt(cx, p); if (f > bf) { bf = f; bx = cx; by = Math.round(yOf(p)) + d; }
          }
          if (dbg === st.x) console.log('  p', p, 'side', side, 'fill', bf.toFixed(2), 'hole', frac(holeMask, W, bx, by, CORE).toFixed(2), 'light', light(bx, by).toFixed(2), 'at', bx);
          if (bf < HEAD_MIN) continue;
          if (!(by >= R0 - 1 && by <= R0 + 4 * S + 1 && (by - R0 + 1) % S <= 2) && !NOBEAM && beamLike(st, side, by)) continue;       // (on a staff line the row runs along the line: no test there)
          found.push({ p, side, x: bx, filled: Math.max(frac(holeMask, W, bx, by, CORE), frac(holeMask, W, bx, by - px(0.2), CORE), frac(holeMask, W, bx, by + px(0.2), CORE)) < 0.4 && (NOLIGHT || light(bx, by) < 0.3), score: bf, light: light(bx, by) });   // a hollow head is hollow in the middle (or just above and below a staff line that crosses it)
        }
      }
      for (let i = found.length - 1; i >= 0; i--) { const y = yOf(found[i].p); if ((endTop.beam && y < st.a + endTop.depth + px(0.45)) || (endBot.beam && y > st.e - endBot.depth - px(0.45))) found.splice(i, 1); }
      // nothing that lies on the strokes of a sharp or natural is a note head
      for (let i = found.length - 1; i >= 0; i--) { const f = found[i], y = yOf(f.p); if (stems.some(q => q.acc && Math.abs(q.x - f.x) < 0.5 * S && q.a - 2 <= y && q.e + 2 >= y)) found.splice(i, 1); }
      if (!found.length) continue;
      // heads sit at one end of the stem: on the left when the stem points up, on the right when it points down
      const mid = (st.a + st.e) / 2, lower = found.filter(f => yOf(f.p) > mid), upper = found.filter(f => yOf(f.p) <= mid);
      const upOK = lower.some(f => f.side < 0), dnOK = upper.some(f => f.side > 0);
      let dir = 0;
      if (upOK && (!dnOK || lower.length >= upper.length)) dir = 1; else if (dnOK) dir = -1;
      if (!dir) continue;
      // keep the heads that reach down (or up) to the end of the stem without a gap
      let heads = found.filter(f => dir > 0 ? yOf(f.p) > st.a + px(1.9) : yOf(f.p) < st.e - px(1.9));
      const main = heads.filter(f => f.side === (dir > 0 ? -1 : 1));
      if (!main.length) continue;
      const kind = main.filter(f => f.filled).length >= main.length / 2;         // a chord is all filled or all hollow
      // a head on the other side of the stem only as the displaced note of a second (the upper one when the stem points up)
      heads = heads.filter(f => f.side === (dir > 0 ? -1 : 1) ? f.filled === kind : main.some(m => m.filled === kind && m.p - f.p === dir));
      // heads on one side of a stem are at least a third apart (seconds go on opposite sides): keep the clearest ones
      const taken = []; heads = heads.sort((a, c) => c.score - a.score).filter(f => { if (taken.some(t => t.p === f.p || (t.side === f.side && Math.abs(t.p - f.p) < 2))) return false; taken.push(f); return true; });
      const filled = kind;
      if (!heads.length) continue;
      heads.sort((a, c) => a.p - c.p);
      const tip = dir > 0 ? st.a : st.e, headY = dir > 0 ? yOf(heads[0].p) : yOf(heads[heads.length - 1].p);
      if (Math.abs(tip - headY) < px(2.0)) continue;                                // too short to be a stem
      // (a small, blurred picture that had to be enlarged shows neither flags nor the end of a stem clearly; counting the
      // whole end of the stem is the better guess there)
      const tipEnd = !strip.blurred ? scanEnd(st, dir > 0, headY + (dir > 0 ? -px(0.8) : px(0.8))) : (dir > 0 ? endTop : endBot);
      let count = tipEnd.count;
      const fm = flagMass(st, dir > 0, headY);
      if (!tipEnd.beam && fm.cross && count < 2) {
        // flags: decided by how many tails a vertical line meets at growing distances from the stem (tuned on rendered scores)
        const x = fm.cross;
        if (x[0] === 2 && x[1] === 2 && x[2] <= 2 && (dir > 0 || (x[2] === 2 && x[3] <= 2))) count = 2;
        else if (count === 1 && dir < 0 && x[0] === 1 && !x[1] && !x[2]) count = 2;
        else if (count === 0 && dir > 0 && x[0] >= 1 && x[1] >= 1 && x[2] >= 1) count = 1;
      }
      if (dbg === -1) console.log('  stem', st.x, 'dir', dir, 'count', count, 'beam', tipEnd.beam, 'flag mass', fm.mass.toFixed(2), 'span', fm.span.toFixed(2), 'far', (fm.far || 0).toFixed(2), 'cross', (fm.cross || []).join(''));
      const xHead = heads.reduce((a, f) => a + f.x, 0) / heads.length;
      notes.push({ x: xHead, stem: st, dir, heads, filled, beams: count, kind: 'note', dbg: { c: tipEnd.count, beam: tipEnd.beam, cross: fm.cross || [], mass: fm.mass, far: fm.far || 0, span: fm.span } });
    }
    return { W, n, b, fb, holes, holeMask, bars, stems, notes };
  }
  // connected ink blobs (8-neighbourhood) of an image
  function components(img, W) {
    const lab = new Int32Array(W * H), list = [], stack = [];
    for (let i = 0; i < W * H; i++) {
      if (!img[i] || lab[i]) continue;
      const id = list.length + 1, c = { id, x0: W, y0: H, x1: 0, y1: 0, size: 0 };
      lab[i] = id; stack.push(i);
      while (stack.length) {
        const q = stack.pop(), x = q % W, y = (q - x) / W;
        c.size++; if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue; const j = yy * W + xx; if (img[j] && !lab[j]) { lab[j] = id; stack.push(j); } }
      }
      c.w = c.x1 - c.x0 + 1; c.h = c.y1 - c.y0 + 1;
      list.push(c);
    }
    return { lab, list };
  }
  OMR._components = components;
  OMR.analyze = analyze;

  // ---------------------------------------------------------------- everything on one staff
  // limits: lowest / highest staff position this staff owns (the space between two staves is shared half and half)
  function readStaff(strip, limits) {
    const r = analyze(strip), W = r.W, n = r.n, b = r.b, { lab, list } = components(n, W);
    const yOf = p => R0 + p * S / 2, start = strip.padX;
    const lim = limits || { pMin: -12, pMax: 20 };
    const vrun = (c, x) => { let best = 0, run = 0, a = 0, ba = 0; for (let y = c.y0; y <= c.y1; y++) { if (lab[y * W + x] === c.id) { if (!run) a = y; run++; if (run > best) { best = run; ba = a; } } else run = 0; } return [best, ba]; };
    const strokesOf = c => { const out = []; let cur = null; for (let x = c.x0; x <= c.x1; x++) { const [len, a] = vrun(c, x); if (len >= 1.6 * S) { if (cur && x - cur.x1 <= 1) { cur.x1 = x; if (len > cur.len) { cur.len = len; cur.a = a; } } else { cur = { x0: x, x1: x, len, a }; out.push(cur); } } } return out; };
    // --- clef: the first big shape on the staff
    let clef = null, prefix = start + px(0.5);
    for (const c of list) {
      if (c.x0 > start + px(4.5) || c.x1 < start - px(0.5) || c.x0 < start - px(1.2)) continue;
      const top = (c.y0 - R0) / S, bot = (c.y1 - R0) / S;
      if (c.h >= 5.2 * S && c.w >= 1.6 * S && c.w <= 3.6 * S && top < -0.5 && bot > 4.3) { clef = 'treble'; prefix = Math.max(prefix, c.x1); c.used = 'clef'; }
      else if (top > -0.6 && top < 0.6 && c.h >= 2.4 * S && c.h <= 3.8 * S && c.w >= 1.6 * S && c.w <= 3.4 * S && c.size > 4 * S * S * 0.2) { clef = 'bass'; prefix = Math.max(prefix, c.x1 + px(0.8)); c.used = 'clef'; }
    }
    // A bass clef engraved in thin strokes falls into pieces where the staff lines cross it, and no single piece looks
    // like a clef. Its two dots do not change: one in each of the two top spaces, one above the other, to the right
    // of a shape that starts at the top line.
    if (!clef) {
      const dot = c => c.w >= px(0.2) && c.w <= px(0.62) && c.h >= px(0.2) && c.h <= px(0.62) && c.size / (c.w * c.h) >= 0.6 && c.x0 >= start + 1.2 * S && c.x0 <= start + 6.5 * S;
      const at = (c, y) => Math.abs((c.y0 + c.y1) / 2 - (R0 + y * S)) <= 0.3 * S;
      const ups = list.filter(c => dot(c) && at(c, 0.5)), downs = list.filter(c => dot(c) && at(c, 1.5));
      for (const u of ups) {
        const d = downs.find(c => Math.abs(c.x0 - u.x0) <= 0.25 * S); if (!d) continue;
        const body = list.filter(c => c !== u && c !== d && c.x1 <= u.x0 + 0.3 * S && c.x0 >= start - 0.6 * S && c.y0 >= R0 - 0.7 * S && c.y1 <= R0 + 4.7 * S && c.size >= 20);
        if (!body.some(c => Math.abs(c.y0 - R0) <= 0.6 * S && c.h >= 1.2 * S)) continue;
        clef = 'bass'; prefix = Math.max(prefix, Math.max(u.x1, d.x1) + px(0.5));
        body.concat([u, d]).forEach(c => { c.used = 'clef'; });
        break;
      }
    }
    // --- notes that survive: not inside the clef, inside this staff's share of the page
    let notes = r.notes.filter(nt => nt.stem.x > prefix + 2);
    notes.forEach(nt => { nt.heads = nt.heads.filter(hd => hd.p >= lim.pMin && hd.p <= lim.pMax); });
    notes = notes.filter(nt => nt.heads.length);
    // a note outside the staff needs ledger lines between it and the staff
    const ledger = (x, k) => { const y = k < 0 ? R0 + k * S : R0 + (4 + k) * S; let hit = 0, tot = 0; for (let xx = Math.round(x - 0.75 * S); xx <= x + 0.75 * S; xx++) { if (xx < 0 || xx >= W) continue; tot++; if (b[y * W + xx] || b[(y - 1) * W + xx] || b[(y + 1) * W + xx]) hit++; } return tot && hit / tot >= 0.7; };
    const ledgerOK = hd => { if (hd.p <= -2) return ledger(hd.x, -1); if (hd.p >= 10) return ledger(hd.x, 1); return true; };
    notes.forEach(nt => { nt.heads = nt.heads.filter(ledgerOK); });
    notes = notes.filter(nt => nt.heads.length);
    const noteIds = new Set(); notes.forEach(nt => noteIds.add(lab[((nt.stem.a + nt.stem.e) >> 1) * W + nt.stem.x]));
    const nearHead = c => notes.some(nt => nt.heads.some(hd => Math.abs((c.x0 + c.x1) / 2 - hd.x) < 0.9 * S && Math.abs((c.y0 + c.y1) / 2 - yOf(hd.p)) < 0.8 * S));
    // --- sort the loose shapes
    const accs = [], dots = [], rests = [], wholes = [];
    for (const c of list) {
      if (c.used || noteIds.has(c.id) || c.x1 <= prefix || c.size < 6) continue;
      const top = (c.y0 - R0) / S, bot = (c.y1 - R0) / S, fill = c.size / (c.w * c.h), cy = (c.y0 + c.y1) / 2;
      if (c.w >= px(0.2) && c.w <= px(0.62) && c.h >= px(0.2) && c.h <= px(0.62) && fill >= 0.6) { dots.push({ x: (c.x0 + c.x1) / 2, y: cy, c }); continue; }
      if (c.h < 0.3 * S || c.w > 3 * S || c.h > 4 * S) continue;
      const st = strokesOf(c);
      if (st.length === 2 && c.h >= 2.3 * S && c.h <= 3.4 * S && c.w >= 0.55 * S && c.w <= 1.5 * S) {
        const L = st[0], Rr = st[1], lBot = (L.a + L.len - c.y0) / c.h, rTop = (Rr.a - c.y0) / c.h;
        accs.push({ type: lBot < 0.86 && rTop > 0.14 && c.w < 0.95 * S ? 'natural' : 'sharp', x0: c.x0, x1: c.x1, y: cy, c }); continue;
      }
      if (st.length === 1 && st[0].x0 - c.x0 <= px(0.3) && st[0].len >= 0.75 * c.h && c.h >= 1.9 * S && c.h <= 3.0 * S && c.w >= 0.55 * S && c.w <= 1.3 * S && fill < 0.6) {
        // a flat: a bare stroke on top, the belly below
        let topW = 0; for (let y = c.y0; y < c.y0 + c.h * 0.35; y++) { let a = c.x1, e = c.x0; for (let x = c.x0; x <= c.x1; x++) if (lab[y * W + x] === c.id) { if (x < a) a = x; if (x > e) e = x; } topW = Math.max(topW, e - a + 1); }
        if (topW <= px(0.4)) { accs.push({ type: 'flat', x0: c.x0, x1: c.x1, y: c.y1 - 0.5 * S, c }); continue; }
      }
      if (nearHead(c)) continue;                                                    // a piece of a note head cut loose by a staff line
      if (c.w >= 0.9 * S && c.w <= 1.9 * S && c.h >= 0.3 * S && c.h <= 0.9 * S && fill >= 0.7 && top > 0.5 && bot < 2.4) { rests.push({ x: (c.x0 + c.x1) / 2, dur: cy < R0 + 1.5 * S ? 1 : 1 / 2, block: true, c }); continue; }
      if (c.h >= 2.3 * S && c.h <= 3.5 * S && c.w >= 0.65 * S && c.w <= 1.7 * S && top > -0.2 && bot < 4.6) {
        // the lower third of a sixteenth rest is only its thin slanted stem; a quarter rest ends in a hook
        let low = 0; for (let y = Math.round(c.y1 - c.h / 4); y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) if (lab[y * W + x] === c.id) low++;
        const lowFill = low / (c.w * (c.h / 4 + 1));
        rests.push({ x: (c.x0 + c.x1) / 2, dur: fill < 0.37 && lowFill < 0.2 && top > 0.8 ? 1 / 16 : 1 / 4, c }); continue;
      }
      if (c.h >= 1.45 * S && c.h < 2.3 * S && c.w >= 0.7 * S && c.w <= 1.5 * S && top > 0.6 && bot < 3.6 && fill < 0.5) { rests.push({ x: (c.x0 + c.x1) / 2, dur: 1 / 8, c }); continue; }
    }
    // --- key signature: the strokes of sharps (in bridged pairs) or flats (one each, belly to the lower right) between the clef and the first note
    const headLeft = hd => hd.x - 0.6 * S;
    accs.sort((a, c) => a.x0 - c.x0);
    const firstX = Math.min.apply(null, notes.map(nt => nt.x - 0.6 * S).concat(r.holes.filter(hl => hl.x > prefix + 3 * S && hl.size > 20 && !r.stems.some(q => Math.abs(q.x - hl.x) < 0.7 * S && q.a - 2 <= hl.y && q.e + 2 >= hl.y) && frac(r.fb, W, Math.round(hl.x), Math.round(yOf(Math.round((hl.y - R0) / (S / 2)))), WHOLE) >= 0.88).map(hl => hl.x - 0.8 * S), [W]));
    const noteStem = new Set(notes.map(nt => nt.stem));
    const zone = r.stems.filter(q => !noteStem.has(q) && q.x > prefix && q.x < Math.min(firstX - 0.5 * S, prefix + 10 * S) && q.a >= R0 - 2.2 * S && q.e <= R0 + 5.6 * S).sort((a, c) => a.x - c.x);
    let key = 0, edge = prefix, last = prefix;
    for (let i = 0; i < zone.length; i++) {
      const q = zone[i];
      if (q.x - last > (key ? 1.6 : 2.6) * S) break;
      if (q.acc) {
        const mate = zone[i + 1];
        if (!mate || !mate.acc || mate.x - q.x > px(0.8) || key < 0) break;
        if (Math.abs((q.e - q.a) - (mate.e - mate.a)) > px(0.5) || Math.abs(q.a - mate.a) > px(0.6)) break;          // a natural: staggered strokes
        key++; i++; last = edge = mate.x + px(0.3);
      } else {
        const belly = r.holes.some(hl => hl.x > q.x && hl.x < q.x + 0.9 * S && hl.y > q.e - 1.1 * S && hl.y < q.e + 0.2 * S);
        if (!belly || key > 0 || q.e - q.a > px(3.2)) break;
        key--; last = edge = q.x + px(0.8);
      }
    }
    // one accidental right against the first note is that note's own
    if (Math.abs(key) === 1 && firstX - edge < 0.75 * S) { key = 0; edge = prefix; }
    accs.forEach(a => { if (key && a.x0 < edge + 2) a.key = true; });
    // --- time signature: something filling the staff from top to bottom line right after clef and key
    let timeX = null;
    {
      const cand = list.filter(c => !c.used && c.x0 > edge - 2 && c.x0 < edge + 3.2 * S && c.h >= 1.1 * S && c.y0 >= R0 - 0.3 * S && c.y1 <= R0 + 4.35 * S && !accs.some(a => a.c === c && a.key));
      cand.sort((a, c) => a.x0 - c.x0);
      for (let i = 0; i < cand.length && !timeX; i++) {
        let x0 = cand[i].x0, x1 = cand[i].x1, y0 = cand[i].y0, y1 = cand[i].y1; const grp = [cand[i]];
        for (let j = i + 1; j < cand.length; j++) if (cand[j].x0 <= x1 - 0.2 * S) { grp.push(cand[j]); x1 = Math.max(x1, cand[j].x1); y0 = Math.min(y0, cand[j].y0); y1 = Math.max(y1, cand[j].y1); }
        if (y0 <= R0 + 0.5 * S && y1 >= R0 + 3.5 * S && y1 <= R0 + 4.6 * S && x1 - x0 >= 0.7 * S && x1 - x0 <= 2.8 * S) { timeX = [x0, x1]; grp.forEach(c => { c.used = 'time'; }); }
      }
    }
    const inTime = x => timeX && x >= timeX[0] - 2 && x <= timeX[1] + 2;
    notes = notes.filter(nt => !inTime(nt.stem.x) && !inTime(nt.x));
    // --- whole notes: a hollow head without a stem, wider than the others
    for (const hl of r.holes) {
      const p = Math.round((hl.y - R0) / (S / 2)), cx = Math.round(hl.x), cy = Math.round(yOf(p));
      if (cx <= prefix || inTime(cx) || r.stems.some(st => Math.abs(st.x - cx) < 1.0 * S && st.a - 2 <= cy && st.e + 2 >= cy) || p < lim.pMin || p > lim.pMax || Math.abs(hl.y - yOf(p)) > 0.3 * S) continue;
      if (notes.some(nt => nt.heads.some(hd => Math.abs(hd.x - cx) < 0.9 * S && Math.abs(hd.p - p) <= 1)) || wholes.some(wn => Math.abs(wn.x - cx) < 0.9 * S && wn.p === p)) continue;
      if (frac(r.fb, W, cx, cy, WHOLE) < 0.88) continue;
      let a = cx, e = cx; while (a > 0 && r.fb[cy * W + a - 1] && cx - a < 2 * S) a--; while (e < W - 1 && r.fb[cy * W + e + 1] && e - cx < 2 * S) e++;
      const wd = e - a + 1, mid = (a + e) / 2;
      if (p % 2 === 0 && p >= 0 && p <= 8 ? false : (wd < 1.3 * S || wd > 2.3 * S)) continue;            // on a staff line the row runs along the line, so the width cannot be measured there
      if (!ledgerOK({ p, x: cx })) continue;
      wholes.push({ x: p % 2 === 0 && p >= 0 && p <= 8 ? cx : Math.round(mid), p });
    }
    const restsOK = rests.filter(q => !q.c.used && !inTime(q.x) && q.x > edge);
    const accNote = accs.filter(a => !a.key && !a.c.used && !inTime((a.x0 + a.x1) / 2));
    // --- bar lines (the line that opens the system is not one)
    let bars = r.bars.filter(q => q.x > prefix && q.x > edge - 2 && !inTime(q.x)).sort((a, c) => a.x - c.x);
    const merged = []; for (const q of bars) { const l = merged[merged.length - 1]; if (l && q.x - l.x < 1.2 * S) { l.x = q.x; l.thick = l.thick || q.thick; l.double = true; l.up = l.up || q.up; l.down = l.down || q.down; } else merged.push(Object.assign({}, q)); }
    const opening = r.bars.filter(q => q.x <= prefix);
    // --- items in reading order
    const items = [];
    for (const nt of notes) {
      const base = nt.filled ? [1 / 4, 1 / 8, 1 / 16, 1 / 32, 1 / 64][Math.min(4, nt.beams)] : 1 / 2;
      items.push({ kind: 'note', x: nt.x, pos: nt.heads.map(hd => hd.p), dur: base, dir: nt.dir, dbg: nt.dbg, filled: nt.filled, heads: nt.heads, right: Math.max.apply(null, nt.heads.map(hd => hd.x)) + 0.6 * S });
    }
    for (const wn of wholes) items.push({ kind: 'note', x: wn.x, pos: [wn.p], dur: 1, dir: 0, heads: [{ p: wn.p, x: wn.x }], right: wn.x + 0.85 * S });
    for (const q of restsOK) items.push({ kind: 'rest', x: q.x, pos: [], dur: q.dur, block: q.block, right: q.c.x1 });
    items.sort((a, c) => a.x - c.x);
    // staccato: a dot straight above or below the note, on the side of the heads (away from the stem)
    for (const d of dots) {
      if (inTime(d.x)) continue;
      for (const it of items) {
        if (it.kind !== 'note' || it.stacc) continue;
        const lowest = it.heads.reduce((a, hd) => hd.p > a.p ? hd : a), highest = it.heads.reduce((a, hd) => hd.p < a.p ? hd : a);
        const below = Math.abs(d.x - lowest.x) <= 0.5 * S && d.y - yOf(lowest.p) >= 0.55 * S && d.y - yOf(lowest.p) <= 1.8 * S;
        const above = Math.abs(d.x - highest.x) <= 0.5 * S && yOf(highest.p) - d.y >= 0.55 * S && yOf(highest.p) - d.y <= 1.8 * S;
        if ((it.dir >= 0 && below) || (it.dir <= 0 && above)) { it.stacc = true; d.stacc = true; break; }
      }
    }
    // dots: just right of a head, in a space
    for (const d of dots) {
      if (inTime(d.x) || d.stacc) continue;
      let best = null;
      for (const it of items) {
        const gap = d.x - it.right; if (gap < -0.1 * S || gap > 1.5 * S) continue;
        const ok = it.kind === 'rest' ? Math.abs(d.y - (R0 + 1.5 * S)) < 1.2 * S : it.pos.some(p => { const ys = p % 2 ? yOf(p) : yOf(p) - S / 2; return Math.abs(d.y - ys) < 0.4 * S || Math.abs(d.y - yOf(p)) < 0.4 * S; });
        if (ok && (!best || gap < d.x - best.right)) best = it;
      }
      if (best && !best.dotted) { best.dotted = true; best.dur *= 1.5; }
    }
    // accidentals: the head just to the right at the same height
    for (const a of accNote) {
      let best = null, bd = 1e9;
      for (const it of items) if (it.kind === 'note') for (const hd of it.heads) { const gap = (hd.x - 0.6 * S) - a.x1, dy = Math.abs(yOf(hd.p) - a.y); if (gap > -0.4 * S && gap < 2.2 * S && dy < 0.6 * S && gap + dy < bd) { bd = gap + dy; best = [it, hd.p]; } }
      if (best) { best[0].acc = best[0].acc || {}; best[0].acc[best[1]] = a.type; }
    }
    return { clef, key, items, bars: merged, opening, timeX, joinUp: r.bars.some(q => q.up), joinDown: r.bars.some(q => q.down), W, strip };
  }
  OMR.readStaff = readStaff;

  // ---------------------------------------------------------------- page -> systems -> ABC
  function readPage(img) {
    const page = locate(img);
    if (!page) return null;
    const st = page.staves;
    const res = st.map((s, i) => {
      const up = i > 0 ? ((s.y - 2 * s.sp) - (st[i - 1].y + 2 * st[i - 1].sp)) / s.sp : 99, dn = i < st.length - 1 ? ((st[i + 1].y - 2 * st[i + 1].sp) - (s.y + 2 * s.sp)) / s.sp : 99;
      const r = readStaff(s.strip, { pMin: -Math.min(12, Math.floor(up)), pMax: 8 + Math.min(12, Math.floor(dn)) });
      const toPage = u => s.xa + (u - s.strip.padX) * s.strip.k;
      r.items.forEach(it => { it.px = toPage(it.x); });
      r.barPx = r.bars.map(q => toPage(q.x));
      return r;
    });
    // staves joined by bar lines form a system
    const systems = []; let cur = [0];
    for (let i = 1; i < res.length; i++) { if (res[i - 1].joinDown && res[i].joinUp) cur.push(i); else { systems.push(cur); cur = [i]; } }
    if (res.length) systems.push(cur);
    if (systems.every(g => g.length === 1) && res.length % 2 === 0 && res.length >= 2 && res.every((r, i) => (i % 2 ? r.clef === 'bass' : r.clef !== 'bass'))) { systems.length = 0; for (let i = 0; i < res.length; i += 2) systems.push([i, i + 1]); }
    return { page, staves: res, systems };
  }
  function barsOfSystem(pg, sys) {
    const il = pg.page.interline, all = [];
    sys.forEach(i => pg.staves[i].barPx.forEach(x => all.push(x)));
    all.sort((a, b) => a - b);
    const cuts = []; for (const x of all) { const l = cuts[cuts.length - 1]; if (l && x - l.x < 1.3 * il) { l.x = (l.x * l.n + x) / (l.n + 1); l.n++; } else cuts.push({ x, n: 1 }); }
    const edges = cuts.filter(c => c.n >= Math.max(1, Math.ceil(sys.length / 2))).map(c => c.x);
    const nb = edges.length + 1, out = sys.map(() => Array.from({ length: nb }, () => []));
    sys.forEach((si, k) => { for (const it of pg.staves[si].items) { let bi = 0; while (bi < edges.length && it.px > edges[bi]) bi++; out[k][bi].push(it); } });
    // a stretch with nothing in it on any staff is not a bar (the space after the last bar line, a time signature taken for a bar line)
    for (let bi = out[0].length - 1; bi >= 0 && out[0].length > 1; bi--) if (out.every(v => !v[bi].length)) out.forEach(v => v.splice(bi, 1));
    return out;
  }
  // notes struck together on one staff become one chord
  function chords(items) {
    const out = [];
    for (const it of items.slice().sort((a, b) => a.x - b.x)) {
      const l = out[out.length - 1];
      if (l && Math.abs(it.x - l.x) < 0.8 * S) {
        if (it.kind === 'rest') continue;
        if (l.kind === 'rest') { out[out.length - 1] = Object.assign({}, it, { pos: it.pos.slice(), acc: Object.assign({}, it.acc) }); continue; }
        it.pos.forEach(p => { if (!l.pos.includes(p)) l.pos.push(p); }); Object.assign(l.acc, it.acc || {}); l.dur = Math.min(l.dur, it.dur);
      } else out.push(Object.assign({}, it, { pos: it.pos.slice(), acc: Object.assign({}, it.acc || {}) }));
    }
    return out;
  }
  const KEYS = { '0': 'C', '1': 'G', '2': 'D', '3': 'A', '4': 'E', '5': 'B', '6': 'F#', '7': 'C#', '-1': 'F', '-2': 'Bb', '-3': 'Eb', '-4': 'Ab', '-5': 'Db', '-6': 'Gb', '-7': 'Cb' };
  function mode(list) { const m = new Map(); let best = null, bn = 0; for (const v of list) { const n = (m.get(v) || 0) + 1; m.set(v, n); if (n > bn) { bn = n; best = v; } } return best; }
  const dia = (clef, p) => (clef === 'bass' ? -2 : 10) - p;                      // steps above middle C
  function abcPitch(d, acc) {
    const o = Math.floor(d / 7), l = 'CDEFGAB'[((d % 7) + 7) % 7];
    return (acc === 'sharp' ? '^' : acc === 'flat' ? '_' : acc === 'natural' ? '=' : '') + (o >= 1 ? l.toLowerCase() + "'".repeat(o - 1) : l + ','.repeat(-o));
  }
  function durTok(dur, unit) {
    const v = dur / unit, n = Math.round(v * 8);                                  // in eighths of the unit
    if (n === 8) return ''; if (n % 8 === 0) return String(n / 8);
    const g = (a, b) => (b ? g(b, a % b) : a), d = g(n, 8); return (n / d === 1 ? '' : n / d) + '/' + (8 / d === 2 ? '' : 8 / d);
  }

  // images: [{ data, width, height }] (one per page, in order). Returns { abc, voices, info } or null when no staff was found.
  OMR.read = function (images, opt) {
    opt = opt || {};
    const pages = []; let k = 0;
    for (const img of images) { const pg = readPage(img); if (pg) pages.push(pg); if (opt.onProgress) opt.onProgress(++k / images.length); }
    if (!pages.length) return null;
    const sysList = [];
    for (const pg of pages) for (const sys of pg.systems) sysList.push({ pg, sys, bars: barsOfSystem(pg, sys).map(v => v.map(chords)) });
    const nV = mode(sysList.map(s => s.sys.length)) || 1;
    const use = sysList.filter(s => s.sys.length === nV);
    // clefs, key
    const clefs = [];
    for (let v = 0; v < nV; v++) clefs.push(mode(use.map(s => s.pg.staves[s.sys[v]].clef).filter(Boolean)) || (nV >= 2 && v === nV - 1 ? 'bass' : 'treble'));
    const key = mode(use.flatMap(s => s.sys.map(i => s.pg.staves[i].key))) || 0;
    // metre from the commonest bar length
    const sum = bar => bar.reduce((a, it) => a + it.dur, 0);
    const lens = use.flatMap(s => s.bars.flatMap(v => v.filter(bar => bar.length).map(bar => Math.round(sum(bar) * 32))));
    const barLen = mode(lens) || 32;
    let dotted = 0, plain = 0; use.forEach(s => s.bars.forEach(v => v.forEach(bar => bar.forEach(it => { if (Math.abs(it.dur - 3 / 8) < 1e-6) dotted++; else if (Math.abs(it.dur - 1 / 4) < 1e-6) plain++; }))));
    const METRE = { 32: '4/4', 24: dotted > plain ? '6/8' : '3/4', 16: '2/4', 12: '3/8', 48: dotted > plain ? '12/8' : '6/4', 36: '9/8', 40: '5/4', 8: '2/8', 20: '5/8', 28: '7/8', 64: '4/2' };
    const metre = METRE[barLen] || '4/4';
    use.forEach(s => s.bars.forEach(v => v.forEach(bar => { if (bar.length === 1 && bar[0].kind === 'rest' && bar[0].block && bar[0].dur === 1) bar[0].dur = barLen / 32; })));
    const small = use.some(s => s.bars.some(v => v.some(bar => bar.some(it => Math.round(it.dur * 64) % 4 !== 0)))), unit = small ? 1 / 32 : 1 / 16;
    // write it out
    // A misread note or bar line leaves a bar too short or too long. Written out as read, the two hands would then
    // drift apart for the rest of the line, so every bar is made the same length in all staves (the shorter ones are
    // filled up with space), and a bar that holds several bars' worth of music is divided where the beats allow it.
    const voices = Array.from({ length: nV }, () => []), body = []; let barNo = 0, odd = 0, total = 0, filled = 0, divided = 0;
    const M = (([a, b]) => a / b)(metre.split('/').map(Number)), EPS = 1e-6;       // one bar of the metre, in whole notes
    for (const s of use) {
      const nb = s.bars[0].length, lines = Array.from({ length: nV }, () => []);
      for (let bi = 0; bi < nb; bi++) {
        const bars = s.bars.map(v => v[bi] || []), lens = bars.map(sum), T = Math.max(...lens) > EPS ? Math.max(...lens) : M;
        // places where a bar line can be added: whole bars from the start, where every staff has a note beginning (or nothing left)
        const cuts = [];
        if (T > M + EPS) for (let c = M; c < T - EPS; c += M) {
          if (bars.every((bar, v) => { if (!bar.length || c >= lens[v] - EPS) return true; let p = 0; for (const it of bar) { if (Math.abs(p - c) < EPS) return true; p += it.dur; } return false; })) cuts.push(c);
        }
        if (cuts.length) divided++;
        for (let v = 0; v < nV; v++) {
          const bar = bars[v], parts = [[]];
          let pos = 0, prevShort = false, ci = 0;
          const beat = /\/8$/.test(metre) && barLen % 12 === 0 ? 3 / 8 : 1 / 4;
          const space = (from, to) => {                     // invisible rests from `from` to `to`, divided at the added bar lines
            while (to - from > EPS) { const stop = ci < cuts.length && cuts[ci] < to - EPS ? cuts[ci] : to; if (stop - from > EPS) parts[parts.length - 1].push('x' + durTok(stop - from, unit)); if (stop < to - EPS) { parts.push([]); ci++; } from = stop; }
          };
          for (const it of bar) {
            if (ci < cuts.length && Math.abs(pos - cuts[ci]) < EPS) { parts.push([]); ci++; prevShort = false; }
            const t = parts[parts.length - 1];
            const ev = { bar: barNo + bi, dur: it.dur, rest: it.kind === 'rest', dbg: it.dbg, dir: it.dir, filled: it.filled, dotted: it.dotted, stacc: !!it.stacc, pos: it.pos.map(p => dia(clefs[v], p)).sort((a, b) => a - b), acc: it.acc || {} };
            voices[v].push(ev);
            const short = !ev.rest && it.dur < 1 / 4 - 1e-9, onBeat = Math.abs(pos / beat - Math.round(pos / beat)) < 1e-6;
            const tok = ev.rest ? 'z' + durTok(it.dur, unit) : (() => { const ps = it.pos.slice().sort((a, b) => b - a).map(p => abcPitch(dia(clefs[v], p), it.acc && it.acc[p])); return (it.stacc ? '.' : '') + (ps.length > 1 ? '[' + ps.join('') + ']' : ps[0]) + durTok(it.dur, unit); })();
            if (t.length && short && prevShort && !onBeat) t[t.length - 1] += tok; else t.push(tok);      // no space = under one beam
            prevShort = short; pos += it.dur;
          }
          if (bar.length) { total++; if (Math.round(lens[v] * 32) !== barLen) odd++; if (T - lens[v] > EPS) filled++; }
          space(pos, T);
          lines[v].push(parts.map(t => t.join(' ')).join(' | '));
        }
      }
      for (let v = 0; v < nV; v++) body.push((nV > 1 ? '[V:' + (v + 1) + '] ' : '') + lines[v].join(' | ') + ' |');
      barNo += nb;
    }
    const head = ['X:1', 'T:' + (opt.title || ''), 'M:' + metre, 'L:' + (small ? '1/32' : '1/16')];
    if (nV === 2) head.push('%%score {1 | 2}'); else if (nV > 2) head.push('%%score ' + Array.from({ length: nV }, (_, i) => i + 1).join(' '));
    head.push('K:' + KEYS[String(Math.max(-7, Math.min(7, key)))]);
    if (nV > 1) clefs.forEach((c, v) => head.push('V:' + (v + 1) + ' clef=' + c));
    else if (clefs[0] === 'bass') head[head.length - 1] += ' clef=bass';
    const notesN = voices.reduce((a, v) => a + v.filter(e => !e.rest).length, 0);
    return { abc: head.concat(body).join('\n') + '\n', voices, clefs, key, metre, info: { pages: pages.length, systems: use.length, skipped: sysList.length - use.length, bars: barNo, oddBars: odd, countedBars: total, filledBars: filled, dividedBars: divided, notes: notesN, angle: pages[0].page.angle, interline: pages[0].page.interline, turned: pages[0].page.turned } };
  };

  OMR._prep = { toGray, shrink, flatten, binarize, lineStats, thinMap, skewAngle, rotate, turn90, findStaves, lineAt, staffExtent, straighten };
  OMR.S = S; OMR.H = H; OMR.R0 = R0; OMR.MT = MT; OMR.MB = MB;
  root.OMR = OMR;
  if (typeof module !== 'undefined' && module.exports) module.exports = OMR;
})(typeof globalThis !== 'undefined' ? globalThis : this);
