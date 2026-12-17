// Random country names for computer-controlled countries and bots.
const PRE = ['Al', 'Bel', 'Cor', 'Dra', 'El', 'Fen', 'Gal', 'Har', 'Is', 'Jor', 'Kal', 'Lor', 'Mar', 'Nor', 'Os',
  'Pel', 'Quen', 'Ros', 'Sar', 'Tal', 'Ul', 'Val', 'Wes', 'Xan', 'Yor', 'Zan', 'Ar', 'Bra', 'Cal', 'Den', 'Esk',
  'Gor', 'Kor', 'Lys', 'Mon', 'Ner', 'Ori', 'Tor', 'Ver', 'Zor', 'Am', 'Bor', 'Cas', 'Dal', 'Ev', 'Mir', 'Sol', 'Tir'];
const MID = ['', '', 'a', 'e', 'i', 'o', 'an', 'or', 'el', 'ar', 'is', 'un', 'ov', 'en'];
const SUF = ['ia', 'land', 'stan', 'ania', 'ora', 'eth', 'mark', 'grad', 'esia', 'avia', 'onia', 'ar', 'istan',
  'ica', 'ova', 'burg', 'ence', 'ary', 'umbia', 'ino', 'ad', 'ea'];

export function makeNamer(rng) {
  const used = new Set();
  return function name() {
    for (let i = 0; i < 200; i++) {
      let n = rng.pick(PRE) + rng.pick(MID) + rng.pick(SUF);
      n = n.charAt(0).toUpperCase() + n.slice(1).toLowerCase();
      if (!used.has(n) && n.length <= 14) { used.add(n); return n; }
    }
    const n = 'Nation ' + (used.size + 1);
    used.add(n);
    return n;
  };
}
