/* Original two-hand scores of public-domain pieces (shown when 「原曲」 is chosen). */
(function (root) {
  'use strict';

  const head = (t, c, m, l, q, k) =>
    `X:1\nT:${t}\nC:${c}\nM:${m}\nL:${l}\nQ:${q}\n%%score {1 | 2}\nV:1 clef=treble\nV:2 clef=bass\nK:${k}\n`;

  // --- Bach: Prelude in C, BWV 846. Each bar is one broken chord played twice. ---
  function bachPrelude() {
    const bars = [
      'C E G c e', 'C D A d f', 'B, D G d f', 'C E G c e', 'C E A e a', 'C D ^F A d', 'B, D G d g', 'B, C E G c',
      'A, C E G c', 'D, A, D ^F c', 'G, B, D G B', 'G, _B, E G ^c', 'F, A, D A d', 'F, _A, D F B', 'E, G, C G c', 'E, F, A, C F',
      'D, F, A, C F', 'G,, D, G, B, F', 'C, E, G, C E', 'C, G, _B, C E', 'F,, F, A, C E', '^F,, C, A, C _E', '_A,, F, B, C D', 'G,, F, G, B, D',
      'G,, E, G, C E', 'G,, D, G, C F', 'G,, D, G, B, F', 'G,, _E, A, C ^F', 'G,, E, G, C G', 'G,, D, G, C F', 'G,, D, G, B, F', 'C,, C, G, _B, E',
    ];
    const bare = s => s.replace(/^[\^_=]+/, '');
    const rh = [], lh = [];
    for (const b of bars) {
      const [n1, n2, n3, n4, n5] = b.split(' ');
      const [a, c, e] = [bare(n3), bare(n4), bare(n5)];
      rh.push(`z2${n3}${n4} ${n5}${a}${c}${e} z2${a}${c} ${e}${a}${c}${e}`);
      lh.push(`${n1}8 ${bare(n1)}8 & z${n2}3-${bare(n2)}4 z${bare(n2)}3-${bare(n2)}4`);
    }
    // bar 33: the run lies in the bass register, so it is written on the lower staff
    rh.push('z16', 'z2GB dfdB dBGB DFED', '[EGc]16');
    lh.push('z2F,A, CFCA, CA,F,A, F,D,F,D, & [C,,C,]16', 'C,,16 & zB,,3-B,,12', '[C,,C,]16');
    let s = head('プレリュード ハ長調 BWV 846', 'J. S. バッハ', '4/4', '1/16', '1/4=72', 'C');
    for (let i = 0; i < rh.length; i += 2) {
      const last = i + 2 >= rh.length;
      s += `[V:1] ${rh.slice(i, i + 2).join(' | ')} ${last ? '|]' : '|'}\n[V:2] ${lh.slice(i, i + 2).join(' | ')} ${last ? '|]' : '|'}\n`;
    }
    return s;
  }

  const minuet = head('メヌエット ト長調 BWV Anh. 114', 'C. ペツォールト（伝 J. S. バッハ）', '3/4', '1/8', '1/4=116', 'G') +
`[V:1] |: d2 GABc | d2 G2 G2 | e2 cdef | g2 G2 G2 |
[V:2] |: [G,B,D]4 A,2 | B,6 | C6 | B,6 |
[V:1] c2 dcBA | B2 cBAG | F2 GABG | A6 |
[V:2] A,6 | G,6 | D2 B,2 G,2 | D2 D,C B,A, |
[V:1] d2 GABc | d2 G2 G2 | e2 cdef | g2 G2 G2 |
[V:2] B,4 A,2 | G,2 B,2 G,2 | C6 | B,2 CB, A,G, |
[V:1] c2 dcBA | B2 cBAG | A2 BAGF | G6 :|
[V:2] A,4 F,2 | G,4 B,2 | C2 D2 D,2 | G,4 G,,2 :|
[V:1] |: b2 gabg | a2 defd | g2 efgd | ^c2 Bc A2 |
[V:2] |: G,6 | F,6 | E,2 G,2 E,2 | A,4 A,,2 |
[V:1] AB ^cd ef | g2 f2 e2 | f2 A2 ^c2 | d6 |
[V:2] A,6 | B,2 D2 ^C2 | D2 F,2 A,2 | D2 D,2 C2 |
[V:1] d2 GF G2 | e2 GF G2 | d2 c2 B2 | AG FG A2 |
[V:2] B,4 B,2 | C4 C2 | B,2 A,2 G,2 | D4 z2 |
[V:1] DE FG AB | c2 B2 A2 | Bd G2 F2 | G6 :|
[V:2] z4 F,2 | E,2 G,2 F,2 | G,2 B,,2 D,2 | G,2 D,2 G,,2 :|
`;

  const elise = head('エリーゼのために（主題部）', 'L. v. ベートーヴェン', '3/8', '1/16', '1/8=126', 'Am') +
`[V:1] e^d |: e^deB=dc | A2z CEA | B2z E^GB | c2z Ee^d |
[V:2] z2 |: z6 | A,,E,A, z3 | E,,E,^G, z3 | A,,E,A, z3 |
[V:1] e^deB=dc | A2z CEA | B2z EcB | [1 A2z2 e^d :| [2 A2z Bcd ||
[V:2] z6 | A,,E,A, z3 | E,,E,^G, z3 | [1 A,,E,A, z3 :| [2 A,,E,A, z3 ||
[V:1] |: e3 Gfe | d3 Fed | c3 Edc | B2z Eez |
[V:2] |: C,G,C z3 | G,,G,B, z3 | A,,E,A, z3 | E,,E,E z3 |
[V:1] zee' zz^d | ezz ^ded | e^deB=dc | A2z CEA |
[V:2] z6 | z6 | z6 | A,,E,A, z3 |
[V:1] B2z E^GB | c2z Ee^d | e^deB=dc | A2z CEA |
[V:2] E,,E,^G, z3 | A,,E,A, z3 | z6 | A,,E,A, z3 |
[V:1] B2z EcB | [1 A2z Bcd :| [2 A2z4 |]
[V:2] E,,E,^G, z3 | [1 A,,E,A, z3 :| [2 A,,E,A, z3 |]
`;

  // original scores, by song id; songs.js holds the melody + chord versions that the arranger turns into levels 1-5
  root.SCORE_ORIG = { 'bach-prelude': bachPrelude(), 'minuet-g': minuet, 'fur-elise': elise };
  // pieces that only exist as an original score
  root.SCORE_ORIG_ONLY = [
    { id: 'bach-prelude', t: 'プレリュード ハ長調 BWV 846', y: 'ぷれりゅーど はちょうちょう へいきんりつ', c: 'J. S. バッハ', g: 'classic', en: 'Prelude in C, BWV 846' },
  ];
})(typeof globalThis !== 'undefined' ? globalThis : this);
