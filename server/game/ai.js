// Computer players. Small computer countries play in their own interest (defend, grow,
// opportunistically grab weak enemy land, answer allies' calls to arms). "Bots" fill empty
// human seats and also pursue annexation, revolutions and sabotage like a human would.
// The AI produces orders in exactly the same format as a human and is validated the same way.

import { bfsDistances } from '../../shared/hex.js';
import {
  COSTS, BUDGET_KEYS, relation, annexThreshold, budgetSummary, INFLUENCE_FOR_CALL_TO_ARMS,
} from '../../shared/rules.js';
import { finances, isNear } from './core.js';

const r1 = x => Math.round(x * 10) / 10;

export function generateAIOrders(s, ctx, cid, rng) {
  const c = s.countries[cid];
  const major = c.isHuman;        // a bot sitting in a player seat
  const T = s.map.terrain, own = s.owner, adj = ctx.adj;
  const isLand = h => T[h] !== 'o' && T[h] !== 'i';
  const gdp = c.gdp;
  const o = { tax: major ? 0.27 : 0.25, budget: {}, builds: [], moves: [], espionage: [], diplomacy: [] };

  const pct = major
    ? { infrastructure: 0.05, welfare: 0.055, technology: 0.04, culture: 0.015, resources: 0.01, counterintel: 0.006 }
    : { infrastructure: 0.045, welfare: 0.05, technology: 0.015, culture: 0, resources: 0.01, counterintel: 0.003 };
  if (c.happiness < 40) pct.welfare += 0.02;
  for (const k of BUDGET_KEYS) o.budget[k] = r1(gdp * pct[k]);

  const fin = finances(s, ctx, cid);
  let sum = budgetSummary(fin, o);
  if (sum.endTreasury < 0) {      // computer countries avoid debt: trim programs
    const f = Math.max(0.2, (sum.general + sum.endTreasury) / Math.max(1, sum.general));
    for (const k of BUDGET_KEYS) o.budget[k] = Math.floor(o.budget[k] * f * 10) / 10;
    sum = budgetSummary(fin, o);
  }
  let spare = sum.endTreasury - (major ? gdp * 0.02 : 0);

  // ---- Threat assessment ----
  const myHexes = ctx.hexes[cid];
  const hostile = oid => oid >= 0 && oid !== cid && relation(c, s.countries[oid]) !== 'ally';
  const front = [], threatAt = new Map();
  let threat = 0;
  for (const h of myHexes) {
    let t = 0, isFront = false;
    for (const n of adj[h]) {
      if (!isLand(n)) continue;
      const on = own[n];
      if (on === cid) continue;
      if (on === -1) { isFront = true; continue; }
      if (hostile(on)) {
        isFront = true;
        const u = s.units[n];
        if (u && u.o === on) t += u.a;
      }
    }
    if (isFront) { front.push(h); threatAt.set(h, t); threat += t; }
  }

  // ---- Build armies ----
  const myArmies = ctx.unitTotals[cid].armies;
  const armyCost = COSTS.army * fin.buildCostMult;
  const aidArmies = Math.floor((c.earmarkedMilitary || 0) / armyCost);
  const desired = Math.ceil(myHexes.length / 4) + Math.ceil(threat * (major ? 0.9 : 0.7)) + (major ? 3 : 0);
  const toBuild = Math.max(0, Math.min(Math.max(0, desired - myArmies) + aidArmies, Math.floor(Math.max(0, spare) * 0.85 / armyCost)));
  if (toBuild > 0 && myHexes.length) {
    const spots = front.length
      ? [...front].sort((a, b) => threatAt.get(b) - threatAt.get(a)).slice(0, 4)
      : [own[c.capital] === cid ? c.capital : myHexes[0]];
    const counts = new Map();
    for (let i = 0; i < toBuild; i++) {
      const h = spots[i % spots.length];
      counts.set(h, (counts.get(h) || 0) + 1);
    }
    for (const [hex, count] of counts) {
      const u = s.units[hex];
      if (u && u.o !== cid) continue;
      o.builds.push({ hex, type: 'army', count });
    }
    spare -= toBuild * armyCost;
  }

  // ---- Movement and attacks ----
  const callTargets = new Set((s.callsToArms || [])
    .filter(x => x.until >= s.turn && s.countries[x.by]?.alive
      && relation(c, s.countries[x.by]) === 'ally'
      && (c.influence?.[x.by] || 0) >= INFLUENCE_FOR_CALL_TO_ARMS
      && relation(c, s.countries[x.target]) !== 'ally')
    .map(x => x.target));
  const distFront = front.length ? bfsDistances(ctx.W, ctx.H, front, 99, h => own[h] === cid) : null;
  const committed = new Set();
  for (const h of myHexes) {
    const u = s.units[h];
    if (!u || u.o !== cid || u.a <= 0) continue;
    if (distFront && distFront[h] === 0) {
      const avail = u.a - 1;   // keep a garrison
      if (avail < 1) continue;
      let best = null, bestScore = -Infinity;
      for (const n of adj[h]) {
        if (!isLand(n) || own[n] === cid || committed.has(n)) continue;
        const on = own[n];
        let score, def = 0;
        if (on === -1) { score = 2; }
        else if (hostile(on)) {
          const tgt = s.countries[on];
          const tu = s.units[n];
          def = (tu && tu.o === on ? tu.a : 0) + (tgt.capital === n && !tu ? 2 : 0);
          const need = def === 0 ? 1 : Math.ceil(def * (major ? 1.8 : 2.2)) + 1;
          if (avail < need) continue;
          let want = major ? 0.8 : c.aggression;
          if (callTargets.has(on)) want = Math.max(want, 0.85);
          if (tgt.isHuman && !major && !callTargets.has(on)) want *= 0.5;
          if (rng.next() > want) continue;
          score = (def === 0 ? 3 : 1) + (tgt.capital === n ? 5 : 0) + (callTargets.has(on) ? 3 : 0) - def * 0.2 + (tgt.isHuman ? 0 : 1);
        } else continue;
        if (score > bestScore) { bestScore = score; best = { n, def }; }
      }
      if (best) {
        const cnt = best.def === 0 ? Math.max(1, Math.ceil(avail / 2)) : avail;
        o.moves.push({ from: h, to: best.n, count: cnt, type: 'army' });
        committed.add(best.n);
      }
    } else if (distFront && distFront[h] > 0) {
      const next = adj[h].filter(n => own[n] === cid && distFront[n] >= 0 && distFront[n] < distFront[h]);
      const cnt = h === c.capital ? u.a - 1 : u.a;
      if (next.length && cnt > 0) o.moves.push({ from: h, to: rng.pick(next), count: cnt, type: 'army' });
    }
  }

  // ---- Bot diplomacy and espionage ----
  if (major) {
    const nearAllies = (ctx.allies[cid] || []).filter(t => isNear(s, ctx, cid, t));
    const annexing = new Set();
    for (const t of nearAllies) {
      if ((s.countries[t].influence[cid] || 0) >= annexThreshold(ctx.hexes[t].length)) {
        o.diplomacy.push({ action: 'annex', target: t });
        annexing.add(t);
      }
    }
    const cand = nearAllies.filter(t => !annexing.has(t))
      .map(t => ({ t, prog: (s.countries[t].influence[cid] || 0) / annexThreshold(ctx.hexes[t].length) }))
      .sort((a, b) => b.prog - a.prog);
    if (cand.length && spare > 10) {
      const amt = r1(Math.min(spare * 0.5, gdp * 0.06));
      o.diplomacy.push({ action: 'aid', target: cand[0].t, amount: amt });
      spare -= amt;
    }
    const nearEnemies = [...new Set(myHexes.flatMap(h => adj[h]).map(n => own[n]))]
      .filter(t => t >= 0 && !s.countries[t].isHuman && hostile(t) && s.countries[t].gov !== c.gov);
    if (nearEnemies.length && spare > 15) {
      nearEnemies.sort((a, b) => (s.countries[b].pressure?.[c.gov] || 0) - (s.countries[a].pressure?.[c.gov] || 0));
      const spend = r1(Math.min(spare * 0.4, gdp * 0.025));
      o.espionage.push({ op: 'coup', target: nearEnemies[0], spend });
      spare -= spend;
    }
    if (spare > 10 && rng.chance(0.3)) {
      const rivals = s.countries.filter(x => x.isHuman && x.alive && x.id !== cid).sort((a, b) => b.gdp - a.gdp);
      if (rivals.length) {
        const spend = r1(Math.min(spare * 0.5, gdp * 0.01));
        o.espionage.push({ op: rng.chance(0.5) ? 'sabotage' : 'unrest', target: rivals[0].id, spend });
      }
    }
  }
  return o;
}
