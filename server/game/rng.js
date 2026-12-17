// Seeded random numbers. All dice are rolled on the server from a secret per-game seed,
// so results are reproducible for auditing but impossible for players to predict.
import { createHash } from 'node:crypto';

export function seedFrom(...parts) {
  return createHash('sha256').update(parts.join(':')).digest().readUInt32LE(0);
}

export function makeRng(seed) {
  let a = seed >>> 0;
  const next = () => {            // mulberry32
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: n => Math.floor(next() * n),
    range: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    die: () => 1 + Math.floor(next() * 6),
    chance: p => next() < p,
    pick: arr => arr[Math.floor(next() * arr.length)],
    shuffle(arr) {
      for (let i = arr.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [arr[i], arr[j]] = [arr[j], arr[i]];
      }
      return arr;
    },
    weighted(obj) {             // { key: weight }
      const entries = Object.entries(obj).filter(([, w]) => w > 0);
      let total = entries.reduce((s, [, w]) => s + w, 0), x = next() * total;
      for (const [k, w] of entries) { if ((x -= w) < 0) return k; }
      return entries[entries.length - 1][0];
    },
  };
}
