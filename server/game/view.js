// Builds what ONE player is allowed to see. This is the anti-cheating boundary: the full
// game state never leaves the server. Hidden from other players: treasury, budget, orders,
// spies, exact stats, and units outside your line of sight (fog of war).

import { bfsDistances } from '../../shared/hex.js';
import { annexThreshold, revolutionThreshold, relation } from '../../shared/rules.js';
import { buildContext, finances } from './core.js';

const roundSig = (x, sig = 2) => {
  if (!x) return 0;
  const p = Math.pow(10, Math.max(0, Math.floor(Math.log10(Math.abs(x))) - sig + 1));
  return Math.round(x / p) * p;
};

export function buildView(s, cid, report) {
  const ctx = buildContext(s);
  const me = s.countries[cid];
  const { W, H } = s.map;

  // --- Line of sight: 2 hexes around your land and units; full sight of allies & spied-on countries
  const sources = [...ctx.hexes[cid]];
  for (const [h, u] of Object.entries(s.units)) if (u.o === cid) sources.push(+h);
  const dist = bfsDistances(W, H, sources, 2);
  const visible = new Uint8Array(ctx.N);
  for (let i = 0; i < ctx.N; i++) if (dist[i] >= 0) visible[i] = 1;
  const intelOn = new Set(Object.entries(me.intel || {}).filter(([, until]) => until >= s.turn).map(([t]) => +t));
  for (const t of [...(ctx.allies[cid] || []), ...intelOn]) for (const h of ctx.hexes[t]) visible[h] = 1;

  const units = {};
  for (const [h, u] of Object.entries(s.units)) if (visible[+h] || u.o === cid) units[h] = u;

  const countries = s.countries.map(c => {
    const hexes = ctx.hexes[c.id].length;
    const base = {
      id: c.id, name: c.name, gov: c.gov, color: c.color, capital: c.capital, alive: c.alive,
      isHuman: c.isHuman, isBot: c.isBot, hexes, relation: relation(me, c),
    };
    if (c.id === cid) return base;
    const spied = intelOn.has(c.id);
    Object.assign(base, {
      gdp: spied ? Math.round(c.gdp) : roundSig(c.gdp, 2),
      tech: spied ? Math.round(c.tech * 10) / 10 : Math.round(c.tech),
      intel: spied,
    });
    if (spied) {
      Object.assign(base, {
        happiness: Math.round(c.happiness), treasury: Math.round(c.treasury),
        armies: ctx.unitTotals[c.id].armies, fleets: ctx.unitTotals[c.id].fleets,
      });
    }
    if (!c.isHuman) {
      Object.assign(base, {
        influence: Math.round(c.influence[cid] || 0), annexAt: annexThreshold(hexes),
        pressure: Math.round(c.pressure[me.gov] || 0), revolutionAt: revolutionThreshold(hexes),
        happinessEst: spied ? Math.round(c.happiness) : Math.round(c.happiness / 10) * 10,
      });
    }
    return base;
  });

  const fin = me.alive ? finances(s, ctx, cid) : null;
  const self = {
    ...countries[cid],
    gdp: me.gdp, treasury: me.treasury, tax: me.tax, happiness: me.happiness, tech: me.tech,
    culturePower: Math.round(me.culturePower), budget: me.budget, history: me.history,
    intelOn: [...intelOn], fin,
    callsToArms: (s.callsToArms || []).filter(x => x.by === cid),
  };

  // Report: only what this player witnessed
  let rep = null;
  if (report) {
    rep = {
      year: report.year,
      events: report.events.filter(e => e.to === 'all' || e.to.includes(cid)).map(e => ({ text: e.text, kind: e.kind })),
      battles: report.battles.filter(b => b.attacker === cid || b.defender === cid || visible[b.hex]),
      revolutions: report.revolutions,
    };
  }

  return {
    turn: s.turn, year: s.year, myId: cid,
    map: { W, H, terrain: s.map.terrain, resource: s.map.resource },
    owner: s.owner,
    visible: Array.from(visible).join(''),
    units, countries, me: self,
    scores: s.scores, settings: s.settings, winner: s.winner,
    fairness: s.fairness, mapMeta: s.mapMeta, landTotal: ctx.landTotal,
    report: rep,
  };
}
