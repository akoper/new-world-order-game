// Hex-grid math shared by the server and the browser.
// The board is a W x H grid of pointy-top hexes in "odd-r" offset layout.
// Columns wrap east-west (like a globe); rows do not wrap (polar ice at top/bottom).

export const SQRT3 = Math.sqrt(3);

// Neighbor order: E, NE, NW, W, SW, SE
const DIRS_EVEN = [[1, 0], [0, -1], [-1, -1], [-1, 0], [-1, 1], [0, 1]];
const DIRS_ODD = [[1, 0], [1, -1], [0, -1], [-1, 0], [0, 1], [1, 1]];

/** Six neighbors in fixed direction order; -1 where off the board (north/south edge). */
export function neighbors6(W, H, i) {
  const c = i % W, r = (i - c) / W;
  const dirs = (r & 1) ? DIRS_ODD : DIRS_EVEN;
  return dirs.map(([dc, dr]) => {
    const rr = r + dr;
    if (rr < 0 || rr >= H) return -1;
    return rr * W + (((c + dc) % W) + W) % W;
  });
}

const adjCache = new Map();
/** Cached adjacency lists (existing neighbors only). */
export function adjacency(W, H) {
  const key = W + 'x' + H;
  let a = adjCache.get(key);
  if (!a) {
    a = [];
    for (let i = 0; i < W * H; i++) a.push(neighbors6(W, H, i).filter(n => n >= 0));
    adjCache.set(key, a);
  }
  return a;
}

function toAxialQ(c, r) { return c - (r - (r & 1)) / 2; }

/** Hex distance, taking east-west wrap into account. */
export function hexDistance(W, a, b) {
  const c1 = a % W, r1 = (a - c1) / W, c2 = b % W, r2 = (b - c2) / W;
  const q1 = toAxialQ(c1, r1);
  let best = Infinity;
  for (const shift of [-W, 0, W]) {
    const q2 = toAxialQ(c2 + shift, r2);
    const dq = q2 - q1, dr = r2 - r1;
    const d = (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
    if (d < best) best = d;
  }
  return best;
}

/**
 * Multi-source breadth-first search. Returns Int16Array of distances (-1 = unreached).
 * passable(h) decides whether the search may step INTO hex h (sources are always included).
 */
export function bfsDistances(W, H, sources, maxDepth = 9999, passable = null) {
  const N = W * H;
  const dist = new Int16Array(N).fill(-1);
  const q = [];
  for (const s of sources) if (dist[s] < 0) { dist[s] = 0; q.push(s); }
  const adj = adjacency(W, H);
  for (let qi = 0; qi < q.length; qi++) {
    const h = q[qi], d = dist[h];
    if (d >= maxDepth) continue;
    for (const n of adj[h]) {
      if (dist[n] < 0 && (!passable || passable(n))) { dist[n] = d + 1; q.push(n); }
    }
  }
  return dist;
}

/** Pixel center of hex i for hex "radius" size (unwrapped copy 0). */
export function hexCenter(W, i, size) {
  const c = i % W, r = (i - c) / W;
  return [size * SQRT3 * (c + 0.5 * (r & 1)) + size * SQRT3 / 2, size * 1.5 * r + size];
}
