// Core helpers used by the turn engine, the computer AI and the API:
// derived data (context), finances, and authoritative order validation.

import { adjacency, bfsDistances } from '../../shared/hex.js';
import {
  GOVERNMENTS, COSTS, LIMITS, BUDGET_KEYS, ESPIONAGE_OPS, DIPLO_ACTIONS, RESOURCES,
  relation, annexThreshold, budgetSummary, clampTax,
} from '../../shared/rules.js';

export const isLandAt = (s, h) => { const t = s.map.terrain[h]; return t !== 'o' && t !== 'i'; };

/** Derived, recomputable data about a state. Cheap enough to rebuild between phases. */
export function buildContext(s) {
  const { W, H } = s.map;
  const N = W * H;
  const nC = s.countries.length;
  const hexes = Array.from({ length: nC }, () => []);
  let landTotal = 0;
  for (let i = 0; i < N; i++) {
    const o = s.owner[i];
    if (o >= 0) hexes[o].push(i);
    if (isLandAt(s, i)) landTotal++;
  }
  const unitTotals = Array.from({ length: nC }, () => ({ armies: 0, fleets: 0 }));
  for (const u of Object.values(s.units)) {
    unitTotals[u.o].armies += u.a;
    unitTotals[u.o].fleets += u.f;
  }
  const allies = s.countries.map(c => (c.isHuman && c.alive)
    ? s.countries.filter(t => !t.isHuman && t.alive && relation(c, t) === 'ally').map(t => t.id)
    : []);
  return { W, H, N, adj: adjacency(W, H), hexes, unitTotals, allies, landTotal, near: {} };
}

/** Set of country ids with territory within 3 hexes of cid's territory (any terrain). */
export function nearSet(s, ctx, cid) {
  if (!ctx.near[cid]) {
    const d = bfsDistances(ctx.W, ctx.H, ctx.hexes[cid], 3);
    const set = new Set();
    for (let i = 0; i < ctx.N; i++) if (d[i] >= 0 && s.owner[i] >= 0 && s.owner[i] !== cid) set.add(s.owner[i]);
    ctx.near[cid] = set;
  }
  return ctx.near[cid];
}
export const isNear = (s, ctx, cid, target) => nearSet(s, ctx, cid).has(target);

/** Natural resources a country can use. Allied computer countries share half of theirs. */
export function strategic(s, ctx, cid) {
  const count = h => s.map.resource[h];
  const r = { oil: 0, metals: 0, grain: 0, resourceBase: 0 };
  for (const h of ctx.hexes[cid]) {
    const t = count(h);
    if (!t) continue;
    r[RESOURCES[t].key] += 1;
    r.resourceBase += RESOURCES[t].value;
  }
  for (const a of ctx.allies[cid] || []) {
    for (const h of ctx.hexes[a]) {
      const t = count(h);
      if (t) r[RESOURCES[t].key] += 0.5;
    }
  }
  return r;
}

/** Finance snapshot for the coming year (everything except the player's own choices). */
export function finances(s, ctx, cid) {
  const c = s.countries[cid];
  const gov = GOVERNMENTS[c.gov];
  const st = strategic(s, ctx, cid);
  const u = ctx.unitTotals[cid];
  const supported = 10 + Math.floor(st.oil * 5);
  const fuelShort = u.armies + u.fleets > supported;
  const upkeep = (u.armies * COSTS.armyUpkeep + u.fleets * COSTS.fleetUpkeep) * gov.militaryCost * (fuelShort ? 1.5 : 1);
  const tradeIncome = (ctx.allies[cid] || []).reduce((sum, a) => sum + s.countries[a].gdp * 0.01, 0);
  return {
    gdp: c.gdp, treasury: c.treasury,
    resourceBase: st.resourceBase, resourceMult: gov.resources,
    tradeIncome, upkeep,
    interest: c.treasury < 0 ? -c.treasury * LIMITS.debtInterest : 0,
    buildCostMult: gov.militaryCost * Math.max(0.7, 1 - st.metals * 0.03),
    maxDebt: c.gdp * LIMITS.maxDebtRatio,
    oil: st.oil, metals: st.metals, grain: st.grain, supported, fuelShort,
    armies: u.armies, fleets: u.fleets,
  };
}

const num = x => { const v = Number(x); return Number.isFinite(v) ? v : NaN; };
const int = x => { const v = Number(x); return Number.isInteger(v) ? v : NaN; };
const r1 = x => Math.round(x * 10) / 10;
const arr = x => Array.isArray(x) ? x : [];

function amphibOK(s, ctx, cid, from, to, count) {
  const T = s.map.terrain, adj = ctx.adj;
  const fleetsAdj = adj[from].reduce((sum, h) => {
    const u = s.units[h];
    return sum + (T[h] === 'o' && u && u.o === cid ? u.f : 0);
  }, 0);
  if (fleetsAdj * COSTS.fleetCapacity < count) return false;
  const passable = h => T[h] === 'o' && (!s.units[h] || s.units[h].o === cid);
  const starts = adj[from].filter(passable);
  const goal = adj[to].filter(h => T[h] === 'o');
  if (!starts.length || !goal.length) return false;
  const dist = bfsDistances(ctx.W, ctx.H, starts, LIMITS.amphibRange - 1, passable);
  return goal.some(g => dist[g] >= 0);
}

function fleetReach(s, ctx, cid, from, to) {
  const T = s.map.terrain;
  const passable = h => T[h] === 'o' && (h === to || !s.units[h] || s.units[h].o === cid);
  const dist = bfsDistances(ctx.W, ctx.H, [from], LIMITS.fleetRange, passable);
  return dist[to] > 0;
}

/**
 * Validate raw orders from a client (or the AI). Never trusts the client:
 * every hex, unit count, target and dollar amount is re-checked here.
 * Returns { errors, orders (cleaned), summary, fin }.
 */
export function validateOrders(s, ctx, cid, raw) {
  const errors = [];
  const c = s.countries[cid];
  const T = s.map.terrain, own = s.owner, adj = ctx.adj;
  const isLand = h => T[h] !== 'o' && T[h] !== 'i';
  const validHex = h => Number.isInteger(h) && h >= 0 && h < ctx.N;
  const o = {
    tax: Math.round(clampTax(raw?.tax ?? c.tax) * 1000) / 1000,
    budget: {}, builds: [], moves: [], espionage: [], diplomacy: [],
  };
  for (const k of BUDGET_KEYS) {
    const v = num(raw?.budget?.[k]);
    o.budget[k] = Number.isFinite(v) ? r1(Math.max(0, Math.min(1e7, v))) : 0;
  }

  for (const b of arr(raw?.builds).slice(0, 60)) {
    const count = int(b?.count), h = b?.hex, type = b?.type;
    if (!validHex(h) || !(count >= 1 && count <= 99) || !['army', 'fleet'].includes(type)) { errors.push('Invalid build order'); continue; }
    if (type === 'army') {
      if (!(isLand(h) && own[h] === cid)) { errors.push('Armies must be built in your own territory'); continue; }
      const u = s.units[h];
      if (u && u.o !== cid) { errors.push('That hex is occupied'); continue; }
    } else {
      if (T[h] !== 'o' || !adj[h].some(n => own[n] === cid && isLand(n))) { errors.push('Fleets must be built in ocean next to your coast'); continue; }
      const u = s.units[h];
      if (u && u.o !== cid) { errors.push('That ocean hex holds a foreign fleet'); continue; }
    }
    o.builds.push({ hex: h, type, count });
  }

  const used = {};
  for (const m of arr(raw?.moves).slice(0, 300)) {
    const from = m?.from, to = m?.to, type = m?.type, count = int(m?.count);
    if (!validHex(from) || !validHex(to) || from === to || !(count >= 1) || !['army', 'fleet'].includes(type)) { errors.push('Invalid move'); continue; }
    const key = type === 'army' ? 'a' : 'f';
    const u = s.units[from];
    const avail = (u && u.o === cid ? u[key] : 0) - (used[from + key] || 0);
    if (count > avail) { errors.push(`Not enough ${type === 'army' ? 'armies' : 'fleets'} for a move from hex ${from}`); continue; }
    const tu = s.units[to];
    const foreign = isLand(to)
      ? (own[to] >= 0 && own[to] !== cid ? own[to] : -1)
      : (tu && tu.o !== cid ? tu.o : -1);
    if (foreign >= 0 && relation(c, s.countries[foreign]) === 'ally') { errors.push(`You cannot attack your ally ${s.countries[foreign].name}`); continue; }
    let amphib = false;
    if (type === 'army') {
      if (!isLand(to)) { errors.push('Armies cannot move into water or ice'); continue; }
      if (!adj[from].includes(to)) {
        if (!amphibOK(s, ctx, cid, from, to, count)) { errors.push('Target is not adjacent and there is no naval transport (need 1 fleet per 2 armies next to the origin and a sea route of 5 hexes or less)'); continue; }
        amphib = true;
      }
    } else {
      if (T[to] !== 'o') { errors.push('Fleets must stay at sea'); continue; }
      if (!fleetReach(s, ctx, cid, from, to)) { errors.push('Fleet target is out of range (3 sea hexes, blocked by foreign fleets)'); continue; }
    }
    used[from + key] = (used[from + key] || 0) + count;
    o.moves.push({ from, to, count, type, amphib });
  }

  for (const e of arr(raw?.espionage).slice(0, 12)) {
    const t = s.countries[e?.target];
    const spend = r1(num(e?.spend));
    if (!ESPIONAGE_OPS[e?.op] || !t || !t.alive || t.id === cid || !(spend >= 1 && spend <= 1e6)) { errors.push('Invalid espionage operation'); continue; }
    if (e.op === 'coup' && t.isHuman) { errors.push('Revolutions can only be funded in computer-controlled countries'); continue; }
    if (e.op === 'coup' && t.gov === c.gov) { errors.push(`${t.name} already shares your government`); continue; }
    o.espionage.push({ op: e.op, target: t.id, spend });
  }

  const annexed = new Set();
  for (const d of arr(raw?.diplomacy).slice(0, 20)) {
    const t = s.countries[d?.target];
    const action = d?.action;
    if (!DIPLO_ACTIONS[action] || !t || !t.alive || t.id === cid) { errors.push('Invalid diplomatic action'); continue; }
    if (action === 'aid' || action === 'military_aid') {
      const amount = r1(num(d.amount));
      if (!(amount >= 1 && amount <= 1e6)) { errors.push('Invalid aid amount'); continue; }
      if (action === 'military_aid' && t.isHuman) { errors.push('Military aid can only go to computer-controlled countries'); continue; }
      o.diplomacy.push({ action, target: t.id, amount });
    } else if (action === 'annex') {
      if (t.isHuman || relation(c, t) !== 'ally') { errors.push('You can only annex allied computer-controlled countries'); continue; }
      const thr = annexThreshold(ctx.hexes[t.id].length);
      if ((t.influence[cid] || 0) < thr) { errors.push(`You need ${thr} influence to annex ${t.name}`); continue; }
      if (!isNear(s, ctx, cid, t.id)) { errors.push(`${t.name} must be within 3 hexes of your territory to annex`); continue; }
      if (annexed.has(t.id)) continue;
      annexed.add(t.id);
      o.diplomacy.push({ action, target: t.id });
    } else if (action === 'call_to_arms') {
      if (relation(c, t) === 'ally') { errors.push('You cannot call to arms against an ally'); continue; }
      o.diplomacy.push({ action, target: t.id });
    }
  }

  const fin = finances(s, ctx, cid);
  const summary = budgetSummary(fin, o);
  if (!summary.ok) errors.push(`Over budget: you would end the year at $${summary.endTreasury.toFixed(1)}B but the debt limit is $${(-fin.maxDebt).toFixed(1)}B`);
  return { errors: [...new Set(errors)], orders: o, summary, fin };
}

/** Like validateOrders but forces the orders to be legal (used when resolving a turn). */
export function sanitizeOrders(s, ctx, cid, raw) {
  let { orders, summary, fin } = validateOrders(s, ctx, cid, raw);
  if (!summary.ok) {
    orders.builds = [];
    orders.espionage = [];
    orders.diplomacy = orders.diplomacy.filter(d => d.action !== 'aid' && d.action !== 'military_aid');
    summary = budgetSummary(fin, orders);
    if (!summary.ok) {
      const over = -fin.maxDebt - summary.endTreasury;
      const f = summary.general > 0 ? Math.max(0, (summary.general - over) / summary.general) : 0;
      for (const k of BUDGET_KEYS) orders.budget[k] = Math.floor(orders.budget[k] * f * 10) / 10;
      summary = budgetSummary(fin, orders);
    }
  }
  return { orders, summary, fin };
}
