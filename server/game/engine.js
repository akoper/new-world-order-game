// The turn engine. One turn = one year. All countries' orders are submitted secretly and
// then resolved together in this order:
//   1. budgets & taxes  2. new units  3. diplomacy (aid, annexation)  4. espionage
//   5. military moves & battles (dice)  6. culture, influence & revolutions
//   7. growth of GDP, happiness & technology  8. victory check
// resolveTurn() is pure: it never mutates the previous state.

import { bfsDistances } from '../../shared/hex.js';
import {
  GOVERNMENTS, TERRAIN, START_YEAR, relation, techBonus, annexThreshold, revolutionThreshold,
  defaultBudget, DEFAULT_DOMINATION, INFLUENCE_FOR_CALL_TO_ARMS,
} from '../../shared/rules.js';
import { buildContext, sanitizeOrders, strategic, isLandAt } from './core.js';
import { generateAIOrders } from './ai.js';
import { makeNamer } from './names.js';

export const PLAYER_COLORS = ['#e11d48', '#0ea5e9', '#f59e0b', '#10b981', '#a855f7'];

function aiColor(rng) {
  const hue = rng.int(360);
  return `hsl(${hue}, ${22 + rng.int(14)}%, ${58 + rng.int(12)}%)`;
}

export function createInitialState(world, seats, settings, rng) {
  const namer = makeNamer(rng);
  const n = seats.length;
  const countries = [];
  seats.forEach((seat, k) => {
    countries.push({
      id: k, seat: seat.seat, name: seat.countryName, isHuman: true, isBot: !!seat.isBot,
      gov: seat.gov, color: PLAYER_COLORS[k], capital: world.players[k].capital, alive: true,
      gdp: 1000, treasury: 100, tax: 0.25, happiness: 60, tech: 3, culturePower: 20,
      influence: {}, pressure: {}, intel: {}, budget: defaultBudget(1000), aggression: 0.5,
      history: [],
    });
  });
  world.ai.forEach((a, j) => {
    countries.push({
      id: n + j, name: namer(), isHuman: false, isBot: false, gov: a.gov, color: aiColor(rng),
      capital: a.capital, alive: true,
      gdp: Math.round(a.size * 14 * (0.7 + rng.next() * 0.6)), treasury: 10, tax: 0.25,
      happiness: 45 + rng.int(25), tech: 1.5 + rng.next() * 1.3, culturePower: 0,
      influence: {}, pressure: {}, intel: {}, budget: null, aggression: 0.1 + rng.next() * 0.35,
      earmarkedMilitary: 0, history: [],
    });
  });

  const s = {
    version: 1, turn: 0, year: START_YEAR,
    map: { W: world.W, H: world.H, terrain: world.terrain, resource: world.resource },
    owner: world.owner, countries, units: {}, callsToArms: [],
    settings: {
      maxTurns: settings.maxTurns,
      dominationPct: settings.dominationPct || DEFAULT_DOMINATION[n],
    },
    fairness: world.meta.fairness, mapMeta: { landRatio: world.meta.landRatio, landHexes: world.meta.landHexes },
    winner: null, scores: [],
  };

  const ctx = buildContext(s);
  const addUnits = (h, o, a, f) => {
    const u = s.units[h] || (s.units[h] = { o, a: 0, f: 0 });
    u.a += a; u.f += f;
  };
  const T = s.map.terrain;
  for (const c of countries) {
    const hs = ctx.hexes[c.id];
    if (c.isHuman) {
      const total = Math.round(hs.length / 8) + 3;
      addUnits(c.capital, c.id, 4, 0);
      const border = rng.shuffle(hs.filter(h => h !== c.capital && ctx.adj[h].some(x => isLandAt(s, x) && s.owner[x] !== c.id)));
      const pool = border.length ? border : rng.shuffle(hs.filter(h => h !== c.capital));
      for (let i = 0; i < total - 4 && pool.length; i++) addUnits(pool[i % pool.length], c.id, 1, 0);
      // Fleets: ocean next to the coastal hex nearest the capital
      const coastal = hs.filter(h => ctx.adj[h].some(x => T[x] === 'o'));
      const dist = bfsDistances(ctx.W, ctx.H, [c.capital], 999);
      coastal.sort((a, b) => dist[a] - dist[b]);
      if (coastal.length) addUnits(ctx.adj[coastal[0]].find(x => T[x] === 'o'), c.id, 0, 3);
    } else {
      addUnits(c.capital, c.id, Math.ceil(hs.length / 5) + 1, 0);
    }
  }
  s.scores = computeScores(s, buildContext(s));
  return s;
}

export function computeScores(s, ctx) {
  const worldGdp = s.countries.reduce((t, c) => t + (c.alive ? c.gdp : 0), 0);
  return s.countries.filter(c => c.isHuman).map(c => {
    const landShare = ctx.hexes[c.id].length / ctx.landTotal;
    const gdpShare = c.alive ? c.gdp / worldGdp : 0;
    return {
      id: c.id, landShare, gdpShare, alive: c.alive,
      score: Math.round((60 * gdpShare + 40 * landShare) * 10) / 10,
    };
  }).sort((a, b) => b.score - a.score);
}

// ---------------------------------------------------------------------------------------

export function resolveTurn(prev, submitted, rng) {
  const s = structuredClone(prev);
  let ctx = buildContext(s);
  const T = s.map.terrain;
  const C = s.countries;
  const report = { turn: s.turn, year: s.year, events: [], battles: [], revolutions: [] };
  const ev = (to, text, kind = 'info') => report.events.push({ to, text, kind });
  const govOf = c => GOVERNMENTS[c.gov];
  for (const c of C) { c._losses = 0; c._hexLost = 0; c._sabotage = 0; c._counter = 0; }

  // ---- 1. Orders ----
  const orders = {};
  for (const c of C) {
    if (!c.alive) continue;
    let raw;
    if (c.isHuman && !c.isBot) {
      raw = submitted[c.id] ?? { tax: c.tax, budget: c.budget, builds: [], moves: [], espionage: [], diplomacy: [] };
    } else {
      raw = generateAIOrders(s, ctx, c.id, rng);
    }
    const res = sanitizeOrders(s, ctx, c.id, raw);
    orders[c.id] = res.orders;
    c._summary = res.summary;
    c._fin = res.fin;
  }

  // ---- 2. Budget & builds ----
  for (const c of C) {
    if (!c.alive) continue;
    const o = orders[c.id], sum = c._summary;
    c.treasury = sum.endTreasury;
    c.tax = o.tax;
    c.budget = o.budget;
    c._counter = o.budget.counterintel * govOf(c).espionage + c.tech * 2;
    c.earmarkedMilitary = 0;
    for (const b of o.builds) {
      const u = s.units[b.hex] || (s.units[b.hex] = { o: c.id, a: 0, f: 0 });
      if (u.o !== c.id) continue;
      if (b.type === 'army') u.a += b.count; else u.f += b.count;
    }
  }

  // ---- 3. Diplomacy ----
  const influenceGain = (amount, c, t) => amount * govOf(c).diplomacy * 250 / (t.gdp + 50);
  const addInfluence = (t, cid, v) => { t.influence[cid] = Math.max(0, (t.influence[cid] || 0) + v); };
  const annexRequests = new Map();
  for (const c of C) {
    if (!c.alive) continue;
    for (const d of orders[c.id].diplomacy) {
      const t = C[d.target];
      if (!t.alive) continue;
      if (d.action === 'aid') {
        if (t.isHuman) {
          t.treasury += d.amount;
          ev([t.id], `${c.name} sent you $${d.amount}B in aid.`, 'good');
          ev([c.id], `You sent $${d.amount}B in aid to ${t.name}.`);
        } else {
          t.gdp += d.amount * 0.3;
          t.treasury += d.amount * 0.5;
          const g = influenceGain(d.amount, c, t);
          if (relation(c, t) === 'ally') addInfluence(t, c.id, g);
          else { addInfluence(t, c.id, g * 0.5); t.pressure[c.gov] = (t.pressure[c.gov] || 0) + g * 0.5; }
          ev([c.id], `Aid of $${d.amount}B to ${t.name} (+${g.toFixed(0)} influence).`);
        }
      } else if (d.action === 'military_aid') {
        t.treasury += d.amount;
        t.earmarkedMilitary = (t.earmarkedMilitary || 0) + d.amount;
        addInfluence(t, c.id, influenceGain(d.amount, c, t) * 0.8);
        ev([c.id], `Military aid of $${d.amount}B to ${t.name}.`);
      } else if (d.action === 'annex') {
        if (!annexRequests.has(t.id)) annexRequests.set(t.id, []);
        annexRequests.get(t.id).push(c.id);
      } else if (d.action === 'call_to_arms') {
        s.callsToArms.push({ by: c.id, target: t.id, until: s.turn + 1 });
        ev([c.id], `You called your allies to arms against ${t.name}. Allies with ${INFLUENCE_FOR_CALL_TO_ARMS}+ influence will attack next year.`);
      }
    }
  }
  for (const [tid, claimants] of annexRequests) {
    const t = C[tid];
    if (!t.alive) continue;
    claimants.sort((a, b) => (t.influence[b] || 0) - (t.influence[a] || 0));
    const winnerId = claimants[0];
    const w = C[winnerId];
    for (let i = 0; i < s.owner.length; i++) if (s.owner[i] === tid) s.owner[i] = winnerId;
    for (const u of Object.values(s.units)) if (u.o === tid) u.o = winnerId;
    w.gdp += t.gdp * 0.9;
    t.alive = false;
    ev('all', `${t.name} has peacefully joined ${w.name}.`, 'major');
    for (const other of claimants.slice(1)) ev([other], `${t.name} chose to join ${w.name} instead of you.`, 'bad');
  }
  ctx = buildContext(s);

  // ---- 4. Espionage ----
  const OP_NAMES = { intel: 'gather intelligence', sabotage: 'sabotage the economy', unrest: 'incite unrest', steal_tech: 'steal technology', coup: 'fund a revolution' };
  for (const c of C) {
    if (!c.alive) continue;
    for (const e of orders[c.id].espionage) {
      const t = C[e.target];
      if (!t.alive) continue;
      const atk = e.spend * govOf(c).espionage;
      const p = 0.15 + 0.7 * atk / (atk + t._counter + 15);
      const success = rng.next() < p;
      const detectP = (success ? 0.15 : 0.45) * (t._counter / (t._counter + atk + 5) + 0.5);
      const detected = rng.next() < detectP;
      let effect = '';
      if (success) {
        if (e.op === 'intel') { c.intel[t.id] = s.turn + 3; effect = `Our agents now report on ${t.name} (3 years).`; }
        else if (e.op === 'sabotage') { const pct = Math.min(0.04, atk / t.gdp * 1.5); t._sabotage += pct; effect = `Sabotage cut ${t.name}'s growth by ${(pct * 100).toFixed(1)}%.`; }
        else if (e.op === 'unrest') { const drop = Math.min(15, 3 + atk / (t.gdp * 0.004)); t.happiness = Math.max(0, t.happiness - drop); effect = `Unrest lowered happiness in ${t.name} by ${drop.toFixed(0)}.`; }
        else if (e.op === 'steal_tech') {
          if (t.tech > c.tech) { const g = Math.min(0.35, (t.tech - c.tech) * 0.25); c.tech += g; effect = `Stole technology from ${t.name} (+${g.toFixed(2)} tech).`; }
          else effect = `${t.name} had no technology worth stealing.`;
        } else if (e.op === 'coup') { t.pressure[c.gov] = (t.pressure[c.gov] || 0) + atk * 3; effect = `Revolutionaries in ${t.name} received our funds (+${(atk * 3).toFixed(0)} pressure).`; }
        ev([c.id], `Operation succeeded: ${effect}`, 'good');
      } else {
        ev([c.id], `Our operation to ${OP_NAMES[e.op]} in ${t.name} failed.`, 'bad');
      }
      if (detected) {
        ev([t.id], `Counter-intelligence caught agents of ${c.name} trying to ${OP_NAMES[e.op]}!`, 'bad');
        ev([c.id], `Our agents in ${t.name} were exposed. They know it was us.`, 'bad');
        if (!t.isHuman) addInfluence(t, c.id, -20);
      } else if (success && (e.op === 'sabotage' || e.op === 'unrest')) {
        ev([t.id], e.op === 'sabotage' ? 'Unknown saboteurs struck our economy.' : 'Unrest is spreading — foreign agents are suspected.', 'bad');
      }
    }
  }

  // ---- 5. Military ----
  for (const c of C) c._fuelShort = c.alive && c._fin ? c._fin.fuelShort : false;
  const moves = [];
  for (const c of C) if (c.alive) for (const m of orders[c.id].moves) moves.push({ ...m, cid: c.id });
  rng.shuffle(moves);
  const hexCount = ctx.hexes.map(h => h.length);

  const fight = (aN, dN, aMod, dMod) => {
    const rounds = [];
    let a = aN, d = dN;
    while (a > 0 && d > 0) {
      const ad = Array.from({ length: Math.min(3, a) }, rng.die).sort((x, y) => y - x);
      const dd = Array.from({ length: Math.min(2, d) }, rng.die).sort((x, y) => y - x);
      let al = 0, dl = 0;
      for (let i = 0; i < Math.min(ad.length, dd.length); i++) {
        if (ad[i] + aMod > dd[i] + dMod) dl++; else al++;
      }
      a -= al; d -= dl;
      if (rounds.length < 40) rounds.push({ a: ad, d: dd, al, dl });
    }
    return { a, d, rounds };
  };

  const eliminate = (loser, byId) => {
    loser.alive = false;
    for (const [h, u] of Object.entries(s.units)) if (u.o === loser.id) delete s.units[h];
    ev('all', `${loser.name} has been eliminated${byId >= 0 ? ' by ' + C[byId].name : ''}.`, 'major');
  };

  const capture = (h, cid, survivors) => {
    const prevOwner = s.owner[h];
    s.owner[h] = cid;
    hexCount[cid]++;
    s.units[h] = { o: cid, a: survivors, f: 0 };
    if (prevOwner < 0) return;
    const loser = C[prevOwner], winner = C[cid];
    const per = loser.gdp / Math.max(1, hexCount[prevOwner]);
    hexCount[prevOwner]--;
    loser.gdp -= per;
    winner.gdp += per * 0.5;
    loser._hexLost++;
    if (loser.capital === h) {
      if (!loser.isHuman) {
        for (let i = 0; i < s.owner.length; i++) if (s.owner[i] === loser.id) { s.owner[i] = cid; hexCount[cid]++; }
        hexCount[loser.id] = 0;
        winner.gdp += loser.gdp * 0.5;
        eliminate(loser, cid);
        ev('all', `${winner.name} captured the capital of ${loser.name} and conquered it.`, 'major');
      } else {
        loser.gdp *= 0.8;
        loser.happiness = Math.max(0, loser.happiness - 15);
        let best = -1, bestD = Infinity;
        const dist = bfsDistances(ctx.W, ctx.H, [h], 999);
        for (let i = 0; i < s.owner.length; i++) if (s.owner[i] === loser.id && dist[i] >= 0 && dist[i] < bestD) { bestD = dist[i]; best = i; }
        if (best < 0) eliminate(loser, cid);
        else { loser.capital = best; ev('all', `${winner.name} captured the capital of ${loser.name}! The government fled.`, 'major'); }
      }
    } else if (hexCount[prevOwner] <= 0) {
      eliminate(loser, cid);
    }
  };

  for (const m of moves) {
    const c = C[m.cid];
    if (!c.alive) continue;
    const src = s.units[m.from];
    if (!src || src.o !== c.id) continue;
    const key = m.type === 'army' ? 'a' : 'f';
    const count = Math.min(m.count, src[key]);
    if (count <= 0) continue;
    src[key] -= count;
    if (src.a <= 0 && src.f <= 0) delete s.units[m.from];
    const putBack = () => { const u = s.units[m.from] || (s.units[m.from] = { o: c.id, a: 0, f: 0 }); u[key] += count; };
    const tgt = s.units[m.to];
    const water = T[m.to] === 'o';
    const defOwner = water ? (tgt ? tgt.o : -1) : s.owner[m.to];
    if (defOwner === c.id || (defOwner === -1 && !tgt)) {
      if (!water && s.owner[m.to] === -1) { s.owner[m.to] = c.id; hexCount[c.id]++; }
      const u = s.units[m.to] || (s.units[m.to] = { o: c.id, a: 0, f: 0 });
      u[key] += count;
      continue;
    }
    const def = C[defOwner];
    if (!def.alive || relation(c, def) === 'ally') { putBack(); continue; }
    const realDef = tgt && tgt.o === defOwner ? (water ? tgt.f : tgt.a) : 0;
    const militia = (!water && realDef === 0 && def.capital === m.to) ? 2 : 0;
    if (realDef + militia === 0) { capture(m.to, c.id, count); continue; }
    const aMod = techBonus(c.tech, def.tech) - (m.amphib ? 1 : 0) - (c._fuelShort ? 1 : 0);
    const dMod = techBonus(def.tech, c.tech) + (water ? 0 : TERRAIN[T[m.to]].defense) + (!water && def.capital === m.to ? 1 : 0) - (def._fuelShort ? 1 : 0);
    const res = fight(count, realDef + militia, aMod, dMod);
    const defLeft = Math.min(realDef, res.d);
    c._losses += count - res.a;
    def._losses += realDef - defLeft;
    const won = res.d === 0;
    report.battles.push({
      hex: m.to, from: m.from, type: m.type, attacker: c.id, defender: def.id,
      aUnits: count, dUnits: realDef, militia, aMod, dMod, amphib: !!m.amphib,
      rounds: res.rounds, aLeft: res.a, dLeft: defLeft, winner: won ? 'attacker' : 'defender',
    });
    if (won) {
      if (water) s.units[m.to] = { o: c.id, a: 0, f: res.a };
      else capture(m.to, c.id, res.a);
    } else if (tgt) {
      if (water) tgt.f = defLeft; else tgt.a = defLeft;
    }
    const where = water ? 'at sea' : `in ${TERRAIN[T[m.to]].name.toLowerCase()}`;
    ev([c.id, def.id], `Battle ${where}: ${c.name} (${count}) attacked ${def.name} (${realDef + militia}). ${won ? c.name + ' won' : def.name + ' held'}.`, 'battle');
  }
  // remove empty stacks
  for (const [h, u] of Object.entries(s.units)) if (u.a <= 0 && u.f <= 0) delete s.units[h];
  s.callsToArms = s.callsToArms.filter(x => x.until >= s.turn + 1);
  ctx = buildContext(s);

  // ---- 6. Culture, influence, revolutions ----
  for (const c of C) {
    if (!c.alive || !c.isHuman) continue;
    c.culturePower = c.culturePower * 0.85 + c.budget.culture * govOf(c).culture;
    const dist = bfsDistances(ctx.W, ctx.H, ctx.hexes[c.id], 6);
    const closest = new Map();
    for (let i = 0; i < ctx.N; i++) {
      const o = s.owner[i];
      if (dist[i] > 0 && o >= 0 && !C[o].isHuman && C[o].alive) {
        if (!closest.has(o) || dist[i] < closest.get(o)) closest.set(o, dist[i]);
      }
    }
    for (const [tid, d] of closest) {
      const t = C[tid];
      const gain = c.culturePower * 0.15 / (1 + d / 2) / (1 + ctx.hexes[tid].length / 10);
      if (relation(c, t) === 'ally') addInfluence(t, c.id, gain);
      else if (t.gov !== c.gov) t.pressure[c.gov] = (t.pressure[c.gov] || 0) + gain;
    }
  }
  for (const t of C) {
    if (!t.alive || t.isHuman) continue;
    for (const k of Object.keys(t.influence)) t.influence[k] = Math.round(t.influence[k] * 0.92 * 10) / 10;
    for (const k of Object.keys(t.pressure)) t.pressure[k] = Math.round(t.pressure[k] * 0.9 * 10) / 10;
    // Revolution?
    const thr = revolutionThreshold(ctx.hexes[t.id].length);
    let bestGov = null, bestEff = 0;
    for (const [g, p] of Object.entries(t.pressure)) {
      if (g === t.gov) continue;
      const eff = p * (1.4 - t.happiness / 100);
      if (eff > bestEff) { bestEff = eff; bestGov = g; }
    }
    if (bestGov && bestEff >= thr) {
      const dice = [rng.die(), rng.die()];
      const bonus = Math.min(4, Math.floor((bestEff - thr) / thr * 4));
      const success = dice[0] + dice[1] + bonus >= 7;
      const from = t.gov;
      report.revolutions.push({ country: t.id, from, to: bestGov, dice, bonus, need: 7, success });
      if (success) {
        t.gov = bestGov;
        t.pressure = {};
        t.happiness = 50;
        for (const c of C) if (c.isHuman && c.alive && c.gov === bestGov) addInfluence(t, c.id, 25);
        ev('all', `Revolution in ${t.name}! ${GOVERNMENTS[from].name} fell; it is now a ${GOVERNMENTS[bestGov].name}.`, 'major');
      } else {
        t.pressure[bestGov] *= 0.5;
        t.happiness = Math.max(0, t.happiness - 5);
        ev('all', `An uprising in ${t.name} was crushed.`, 'info');
      }
    }
  }

  // ---- 7. Growth ----
  const alive = C.filter(c => c.alive);
  const worldTech = alive.reduce((t, c) => t + c.tech, 0) / Math.max(1, alive.length);
  ctx = buildContext(s);
  for (const c of alive) {
    const gov = govOf(c), b = c.budget || {}, gdp = Math.max(1, c.gdp);
    const ratio = k => Math.max(0, (b[k] || 0) / gdp);
    const st = strategic(s, ctx, c.id);
    const inDebt = c.treasury < -0.3 * gdp;
    let g = 0.012 + gov.growth + 0.12 * Math.sqrt(ratio('infrastructure')) + 0.002 * c.tech
      + (c.happiness - 50) / 2000 - Math.max(0, c.tax - 0.30) * 0.2 - (inDebt ? 0.01 : 0)
      - c._sabotage - (c.happiness < 35 ? 0.01 : 0);
    g = Math.max(-0.15, Math.min(0.12, g));
    c.gdp = Math.max(5, Math.round(gdp * (1 + g) * 10) / 10);
    const target = gov.happinessBase + 60 * Math.sqrt(ratio('welfare')) - (c.tax - 0.25) * 120
      + Math.min(8, st.grain * 1.5) - (inDebt ? 5 : 0)
      - Math.min(20, gov.warWeariness * c._losses * 0.5) - c._hexLost * 2;
    c.happiness = Math.max(0, Math.min(100, Math.round((c.happiness + (target - c.happiness) * gov.inertia) * 10) / 10));
    c.tech = Math.round((c.tech + gov.tech * 0.7 * Math.sqrt(ratio('technology')) + 0.03 + Math.max(0, worldTech - c.tech) * 0.04) * 1000) / 1000;
    if (c.happiness < 20 && rng.chance(0.35)) {
      c.gdp = Math.round(c.gdp * 0.97 * 10) / 10;
      let lost = 0;
      for (const u of Object.values(s.units)) if (u.o === c.id && u.a > 1) { const x = Math.ceil(u.a * 0.15); u.a -= x; lost += x; }
      ev(c.isHuman ? 'all' : [c.id], `Riots in ${c.name}! ${lost} armies deserted and the economy shrank.`, 'bad');
    }
    c.history.push({ year: s.year, gdp: c.gdp, happiness: c.happiness, tech: c.tech });
    if (c.history.length > 80) c.history.shift();
  }
  for (const c of C) {
    for (const k of ['_losses', '_hexLost', '_sabotage', '_counter', '_summary', '_fin', '_fuelShort']) delete c[k];
  }

  // ---- 8. Victory ----
  s.turn += 1;
  s.year += 1;
  s.scores = computeScores(s, ctx);
  const humansAlive = C.filter(c => c.isHuman && c.alive);
  const dominator = s.scores.find(x => x.alive && x.landShare >= s.settings.dominationPct);
  if (dominator) s.winner = { countryId: dominator.id, reason: `controls ${(dominator.landShare * 100).toFixed(1)}% of the world's land` };
  else if (humansAlive.length === 1) s.winner = { countryId: humansAlive[0].id, reason: 'is the last nation standing' };
  else if (humansAlive.length === 0) s.winner = { countryId: -1, reason: 'no nation survived' };
  else if (s.turn >= s.settings.maxTurns) s.winner = { countryId: s.scores[0].id, reason: `had the highest power score (${s.scores[0].score}) when time ran out` };
  if (s.winner) ev('all', s.winner.countryId >= 0 ? `GAME OVER: ${C[s.winner.countryId].name} wins — it ${s.winner.reason}.` : 'GAME OVER: no winner.', 'major');

  return { state: s, report, orders };
}
