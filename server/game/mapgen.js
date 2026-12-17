// Random world generation with fairness guarantees for the human players.
//
// Steps: fractal-noise continents -> terrain -> place player capitals far apart on big
// landmasses -> grow every player to EXACTLY the same number of hexes -> seed and grow
// computer countries in the leftover land -> scatter resources, then top up players so
// resource wealth is equal -> assign computer-country governments so every player has a
// similar balance of friendly vs hostile neighbors. Maps that fail a check are thrown away
// and regenerated with the next seed.

import { adjacency, hexDistance, bfsDistances } from '../../shared/hex.js';
import { RESOURCES } from '../../shared/rules.js';
import { makeRng } from './rng.js';

const SIZES = { 2: [60, 34], 3: [66, 36], 4: [72, 40], 5: [78, 44] };
const LAND = { low: 0.27, normal: 0.36, high: 0.47 };
const AI_AVG_SIZE = { few: 20, normal: 13, many: 8 };
const AI_GOV_WEIGHTS = { democracy: 0.28, communism: 0.28, monarchy: 0.28, dictatorship: 0.16 };
const PLAYER_LAND_SHARE = 0.42;     // share of all land given to the human players together
const NEAR_RADIUS = 5;               // "neighborhood" for fairness of allies/enemies

export function generateWorld(settings, players, seed) {
  let lastReason = '';
  for (let attempt = 0; attempt < 120; attempt++) {
    const rng = makeRng((seed ^ Math.imul(attempt + 1, 0x9E3779B1)) >>> 0);
    const res = tryGenerate(settings, players, rng);
    if (res.ok) { res.world.meta.attempts = attempt + 1; return res.world; }
    lastReason = res.reason;
  }
  throw new Error('Could not generate a fair map with these settings (' + lastReason + ')');
}

function smooth(t) { return t * t * (3 - 2 * t); }

function fractalNoise(W, H, rng, freqs, amps) {
  const out = new Float64Array(W * H);
  for (let k = 0; k < freqs.length; k++) {
    const fx = freqs[k];
    const fy = Math.max(2, Math.round(fx * H / W * 1.15)) + 1;
    const lat = Array.from({ length: fx * fy }, () => rng.next());
    for (let i = 0; i < W * H; i++) {
      const c = i % W, r = (i - c) / W;
      const x = (c + 0.5 * (r & 1)) / W * fx;
      const y = r / (H - 1) * (fy - 1);
      const x0 = Math.floor(x), y0 = Math.min(fy - 2, Math.floor(y));
      const tx = smooth(x - x0), ty = smooth(y - y0);
      const x1 = (x0 + 1) % fx;
      const v00 = lat[y0 * fx + x0 % fx], v10 = lat[y0 * fx + x1];
      const v01 = lat[(y0 + 1) * fx + x0 % fx], v11 = lat[(y0 + 1) * fx + x1];
      out[i] += amps[k] * ((v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty);
    }
  }
  return out;
}

/** Round-robin territorial growth. Each country claims the frontier hex nearest its seed. */
function grow(W, adj, owner, isLand, list, rng, jitter) {
  const frontier = list.map(() => new Set());
  const size = list.map(() => 0);
  list.forEach((c, k) => {
    if (owner[c.seed] < 0) { owner[c.seed] = c.id; size[k] = 1; }
    else if (owner[c.seed] === c.id) size[k] = 1;
    for (const n of adj[c.seed]) if (isLand(n) && owner[n] < 0) frontier[k].add(n);
  });
  // Also pick up frontier of already-owned territory (for second-phase growth)
  list.forEach((c, k) => {
    if (!c.existing) return;
    size[k] = c.existing.length;
    for (const h of c.existing) for (const n of adj[h]) if (isLand(n) && owner[n] < 0) frontier[k].add(n);
  });
  let active = true, round = 0;
  while (active) {
    active = false;
    const start = round++ % list.length;
    for (let j = 0; j < list.length; j++) {
      const k = (start + j) % list.length;
      const c = list[k];
      if (size[k] >= c.target) continue;
      let best = -1, bestScore = Infinity;
      for (const h of frontier[k]) {
        if (owner[h] >= 0) { frontier[k].delete(h); continue; }
        const s = hexDistance(W, c.seed, h) + rng.next() * jitter;
        if (s < bestScore) { bestScore = s; best = h; }
      }
      if (best < 0) continue;
      owner[best] = c.id; size[k]++; frontier[k].delete(best);
      for (const n of adj[best]) if (isLand(n) && owner[n] < 0) frontier[k].add(n);
      active = true;
    }
  }
  return size;
}

function tryGenerate(settings, players, rng) {
  const n = players.length;
  const [W, H] = SIZES[n];
  const N = W * H;
  const adj = adjacency(W, H);
  const landRatio = (LAND[settings.land] ?? LAND.normal) + (rng.next() - 0.5) * 0.06;

  // --- Elevation & moisture ---
  const elev = fractalNoise(W, H, rng, [3, 6, 12, 24], [1, 0.5, 0.25, 0.12]);
  const moist = fractalNoise(W, H, rng, [4, 8, 16], [1, 0.5, 0.25]);
  const terrain = new Array(N).fill('o');
  const latOf = i => Math.abs(((Math.floor(i / W) + 0.5) / H) * 2 - 1);
  const cand = [];
  const e2 = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const r = Math.floor(i / W);
    if (r < 2 || r >= H - 2) { terrain[i] = 'i'; continue; }
    e2[i] = elev[i] - Math.max(0, latOf(i) - 0.68) * 0.9;
    cand.push(i);
  }
  cand.sort((a, b) => e2[b] - e2[a]);
  const landCount = Math.round(cand.length * landRatio);
  const land = cand.slice(0, landCount);
  const landByMoist = [...land].sort((a, b) => moist[a] - moist[b]);
  const moistRank = new Float64Array(N);
  landByMoist.forEach((h, k) => { moistRank[h] = k / land.length; });
  land.forEach((h, k) => {
    const lat = latOf(h), elevRank = k / land.length;
    if (lat > 0.78) terrain[h] = 't';
    else if (elevRank < 0.12) terrain[h] = 'm';
    else if (moistRank[h] < 0.2 && lat < 0.55) terrain[h] = 'd';
    else if (moistRank[h] > 0.66) terrain[h] = 'f';
    else terrain[h] = 'p';
  });
  const isLand = h => terrain[h] !== 'o' && terrain[h] !== 'i';
  const isCoast = h => isLand(h) && adj[h].some(x => terrain[x] === 'o');

  // --- Landmasses ---
  const mass = new Int32Array(N).fill(-1);
  const massSize = [];
  for (const h of land) {
    if (mass[h] >= 0) continue;
    const id = massSize.length;
    const d = bfsDistances(W, H, [h], 9999, isLand);
    let cnt = 0;
    for (let i = 0; i < N; i++) if (d[i] >= 0) { mass[i] = id; cnt++; }
    massSize.push(cnt);
  }

  // --- Player capitals ---
  const playerSize = Math.max(25, Math.min(120, Math.floor(landCount * PLAYER_LAND_SHARE / n)));
  const capCand = land.filter(h => {
    const r = Math.floor(h / W);
    return massSize[mass[h]] >= playerSize * 1.25 && r >= 5 && r < H - 5 && !isCoast(h);
  });
  if (capCand.length < n * 3) return { ok: false, reason: 'not enough large landmasses' };
  let caps = null, capsScore = -1;
  for (let t = 0; t < 40; t++) {
    const picks = [rng.pick(capCand)];
    while (picks.length < n) {
      let best = -1, bestD = -1;
      for (let s = 0; s < 250; s++) {
        const h = rng.pick(capCand);
        const d = Math.min(...picks.map(p => hexDistance(W, p, h)));
        if (d > bestD) { bestD = d; best = h; }
      }
      picks.push(best);
    }
    let minPair = Infinity;
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) minPair = Math.min(minPair, hexDistance(W, picks[a], picks[b]));
    if (minPair > capsScore) { capsScore = minPair; caps = picks; }
  }
  if (capsScore < 8) return { ok: false, reason: 'capitals too close' };
  // Shared landmass must have room for everyone placed on it
  const need = {};
  for (const c of caps) need[mass[c]] = (need[mass[c]] || 0) + playerSize;
  for (const [m, v] of Object.entries(need)) if (v > massSize[m] * 0.8) return { ok: false, reason: 'crowded landmass' };

  // --- Grow players to identical size ---
  const owner = new Int16Array(N).fill(-1);
  const pList = caps.map((seed, k) => ({ id: k, seed, target: playerSize }));
  const pSizes = grow(W, adj, owner, isLand, pList, rng, 1.0);
  if (pSizes.some(s => s !== playerSize)) return { ok: false, reason: 'player could not reach full size' };
  const pHexes = caps.map(() => []);
  for (let i = 0; i < N; i++) if (owner[i] >= 0) pHexes[owner[i]].push(i);
  const coastCount = pHexes.map(hs => hs.filter(isCoast).length);
  if (coastCount.some(c => c < 3)) return { ok: false, reason: 'landlocked player' };
  const nearestRival = caps.map((c, k) => Math.min(...caps.filter((_, j) => j !== k).map(o => hexDistance(W, c, o))));
  if (Math.min(...nearestRival) / Math.max(...nearestRival) < 0.5) return { ok: false, reason: 'unequal exposure to rivals' };

  // --- Computer countries ---
  const remaining = land.filter(h => owner[h] < 0);
  const avg = AI_AVG_SIZE[settings.aiDensity] ?? AI_AVG_SIZE.normal;
  const aiTarget = Math.max(n + 2, Math.round(remaining.length / avg * (0.85 + rng.next() * 0.3)));
  const seeds = [];
  // Every unclaimed island/region of 3+ hexes gets at least one country
  const freeMass = new Int32Array(N).fill(-1);
  const freeRegions = [];
  for (const h of remaining) {
    if (freeMass[h] >= 0) continue;
    const d = bfsDistances(W, H, [h], 9999, x => isLand(x) && owner[x] < 0);
    const region = [];
    for (let i = 0; i < N; i++) if (d[i] >= 0) { freeMass[i] = freeRegions.length; region.push(i); }
    freeRegions.push(region);
  }
  for (const region of freeRegions) if (region.length >= 3) seeds.push(rng.pick(region));
  const shuffled = rng.shuffle([...remaining]);
  for (let minSep = 4; minSep >= 2 && seeds.length < aiTarget; minSep--) {
    for (const h of shuffled) {
      if (seeds.length >= aiTarget) break;
      if (freeRegions[freeMass[h]].length < 3) continue;
      if (seeds.every(s => hexDistance(W, s, h) >= minSep)) seeds.push(h);
    }
  }
  const aiList = seeds.map((seed, j) => {
    const x = rng.next();
    const target = x < 0.5 ? rng.range(2, 6) : x < 0.85 ? rng.range(7, 14) : rng.range(15, 25);
    return { id: n + j, seed, target };
  });
  grow(W, adj, owner, isLand, aiList, rng, 1.6);
  // Fill the rest of the reachable land
  const aiHexes = aiList.map(() => []);
  for (let i = 0; i < N; i++) if (owner[i] >= n) aiHexes[owner[i] - n].push(i);
  grow(W, adj, owner, isLand, aiList.map((a, j) => ({ ...a, target: Infinity, existing: aiHexes[j] })), rng, 1.6);
  const aiSize = aiList.map(() => 0);
  for (let i = 0; i < N; i++) if (owner[i] >= n) aiSize[owner[i] - n]++;

  // --- Resources ---
  const resource = new Uint8Array(N);
  const RW = {
    p: { 1: 1, 2: 0.5, 3: 4 }, f: { 1: 0.5, 2: 1, 3: 1.5 }, m: { 1: 0.5, 2: 4, 3: 0.2 },
    d: { 1: 3, 2: 1, 3: 0.2 }, t: { 1: 2, 2: 1, 3: 0.2 },
  };
  for (const h of land) if (rng.chance(0.11)) resource[h] = +rng.weighted(RW[terrain[h]]);
  // Each player: at least 2 of every resource, then equal total value
  const value = k => pHexes[k].reduce((s, h) => s + (resource[h] ? RESOURCES[resource[h]].value : 0), 0);
  const addRes = (k, type) => {
    const free = pHexes[k].filter(h => !resource[h]);
    if (!free.length) return false;
    resource[rng.pick(free)] = type;
    return true;
  };
  for (let k = 0; k < n; k++) {
    for (const type of [1, 2, 3]) {
      while (pHexes[k].filter(h => resource[h] === type).length < (type === 1 ? 3 : 2)) if (!addRes(k, type)) break;
    }
  }
  const maxV = Math.max(...pHexes.map((_, k) => value(k)));
  for (let k = 0; k < n; k++) {
    let guard = 0;
    while (value(k) < maxV - 1 && guard++ < 50) {
      const gap = maxV - value(k);
      addRes(k, gap >= 5 ? 1 : gap >= 3 ? 2 : 3);
    }
  }

  // --- Governments of computer countries (balanced per player) ---
  const nearAI = pHexes.map(hs => {
    const d = bfsDistances(W, H, hs, NEAR_RADIUS);
    const set = new Set();
    for (let i = 0; i < N; i++) if (d[i] >= 0 && owner[i] >= n) set.add(owner[i] - n);
    return [...set];
  });
  let bestGovs = null, bestSpread = Infinity, bestScores = null;
  for (let t = 0; t < 500; t++) {
    const govs = aiList.map(() => rng.weighted(AI_GOV_WEIGHTS));
    // Every player government needs some allies in the world
    let fine = true;
    for (const p of players) if (govs.filter(g => g === p.gov).length < 2) { fine = false; break; }
    if (!fine) continue;
    const scores = players.map((p, k) => nearAI[k].reduce((s, j) => s + (govs[j] === p.gov ? aiSize[j] : -aiSize[j]), 0));
    const spread = Math.max(...scores) - Math.min(...scores);
    if (spread < bestSpread) { bestSpread = spread; bestGovs = govs; bestScores = scores; }
  }
  if (!bestGovs) return { ok: false, reason: 'could not balance governments' };

  const fairness = players.map((p, k) => {
    const allies = nearAI[k].filter(j => bestGovs[j] === p.gov);
    return {
      hexes: pSizes[k], resourceValue: value(k), coast: coastCount[k],
      nearbyAllies: allies.length, nearbyAllyHexes: allies.reduce((s, j) => s + aiSize[j], 0),
      nearbyEnemies: nearAI[k].length - allies.length,
      nearbyEnemyHexes: nearAI[k].filter(j => bestGovs[j] !== p.gov).reduce((s, j) => s + aiSize[j], 0),
      nearestRivalDistance: nearestRival[k],
    };
  });

  return {
    ok: true,
    world: {
      W, H,
      terrain: terrain.join(''),
      resource: Array.from(resource),
      owner: Array.from(owner),
      players: caps.map((capital, k) => ({ capital, hexes: pHexes[k] })),
      ai: aiList.map((a, j) => ({ capital: a.seed, size: aiSize[j], gov: bestGovs[j] })), // index j <-> country id n + j
      meta: { landRatio: +landRatio.toFixed(3), landHexes: landCount, playerSize, fairness, balanceSpread: bestSpread },
    },
  };
}
