// Game rules and constants shared by the server (authoritative) and the browser (for previews).
// Tuning numbers live here so the game can be balanced in one place.

export const START_YEAR = 2026;

export const GOVERNMENTS = {
  democracy: {
    name: 'Democracy', color: '#3b82f6', playable: true,
    desc: 'Free markets and a free press. Faster growth, happier people, stronger culture and technology. Weaker spies, and voters hate losing wars.',
    growth: 0.010, happinessBase: 58, inertia: 0.35, tech: 1.2, culture: 1.4, espionage: 0.85,
    diplomacy: 1.1, militaryCost: 1.0, resources: 1.0, warWeariness: 2.0,
  },
  communism: {
    name: 'Communism', color: '#dc2626', playable: true,
    desc: 'State-run economy. Cheap armies and excellent spies; people tolerate losses. Slower growth and lower happiness.',
    growth: 0.004, happinessBase: 50, inertia: 0.25, tech: 1.0, culture: 0.9, espionage: 1.35,
    diplomacy: 0.9, militaryCost: 0.8, resources: 1.1, warWeariness: 0.8,
  },
  monarchy: {
    name: 'Monarchy', color: '#9333ea', playable: true,
    desc: 'Tradition and royal prestige. Superb diplomacy and resource wealth; very stable people. Technology lags.',
    growth: 0.007, happinessBase: 55, inertia: 0.2, tech: 0.9, culture: 1.1, espionage: 1.0,
    diplomacy: 1.4, militaryCost: 0.95, resources: 1.3, warWeariness: 1.0,
  },
  dictatorship: {
    name: 'Military Dictatorship', color: '#57534e', playable: false,
    desc: 'Computer-controlled only. Hostile to everyone, including other dictatorships. Can be toppled by revolution.',
    growth: 0.003, happinessBase: 42, inertia: 0.2, tech: 0.8, culture: 0.6, espionage: 1.2,
    diplomacy: 0.6, militaryCost: 0.8, resources: 1.1, warWeariness: 0.5,
  },
};
export const PLAYABLE_GOVS = Object.keys(GOVERNMENTS).filter(k => GOVERNMENTS[k].playable);

// Terrain codes used in state.map.terrain (one character per hex)
export const TERRAIN = {
  o: { name: 'Ocean', water: true, defense: 0 },
  i: { name: 'Polar ice', impassable: true, defense: 0 },
  p: { name: 'Plains', defense: 0 },
  f: { name: 'Forest', defense: 0 },
  m: { name: 'Mountains', defense: 1 },
  d: { name: 'Desert', defense: 0 },
  t: { name: 'Tundra', defense: 0 },
};
export const isLandCode = t => t !== 'o' && t !== 'i';

// Resource codes in state.map.resource: 0 none, 1 oil, 2 metals, 3 grain
export const RESOURCES = [
  null,
  { key: 'oil', name: 'Oil', value: 5, color: '#111827', help: 'Revenue. Every country fuels 10 units, plus 5 per oil field; running short gives -1 on every die and +50% upkeep.' },
  { key: 'metals', name: 'Metals', value: 3, color: '#9ca3af', help: 'Revenue. Each metals hex makes new units 3% cheaper (max 30%).' },
  { key: 'grain', name: 'Grain', value: 2, color: '#eab308', help: 'Revenue. Each grain hex adds +1.5 happiness (max +8).' },
];

export const COSTS = {
  army: 12, fleet: 18,          // $B to build (before government & metals modifiers)
  armyUpkeep: 1.5, fleetUpkeep: 2.5,
  fleetCapacity: 2,            // armies carried per fleet for amphibious moves
};

export const LIMITS = {
  taxMin: 0.10, taxMax: 0.50,
  maxDebtRatio: 0.5,           // may borrow down to -50% of GDP
  debtInterest: 0.06,
  fleetRange: 3,
  amphibRange: 5,
};

export const BUDGET_KEYS = ['infrastructure', 'welfare', 'technology', 'culture', 'resources', 'counterintel'];
export const BUDGET_INFO = {
  infrastructure: { label: 'Economy & infrastructure', help: 'Grows GDP. Diminishing returns.' },
  welfare: { label: 'Healthcare & welfare', help: 'Raises happiness. Unhappy people slow the economy and can riot.' },
  technology: { label: 'Science & technology', help: 'Raises tech level. Every 2 levels ahead of an enemy adds +1 to all your battle dice.' },
  culture: { label: 'Cultural influence', help: 'Builds culture power that spreads to nearby computer countries: influence over allies, revolutionary pressure on enemies.' },
  resources: { label: 'Natural resources', help: 'Raises extraction from your oil, metals and grain hexes.' },
  counterintel: { label: 'Counter-intelligence', help: 'Protects you from foreign spies and helps catch them.' },
};

export const ESPIONAGE_OPS = {
  intel: { label: 'Gather intelligence', help: 'Reveals the target\'s secret stats and all of its units for 3 years.' },
  sabotage: { label: 'Sabotage economy', help: 'Cuts the target\'s GDP growth this year.' },
  unrest: { label: 'Incite unrest', help: 'Lowers the target\'s happiness.' },
  steal_tech: { label: 'Steal technology', help: 'If the target is more advanced, you gain part of the gap.' },
  coup: { label: 'Fund revolution', help: 'Computer countries only: pushes them toward your form of government.' },
};

export const DIPLO_ACTIONS = {
  aid: { label: 'Economic aid', help: 'Give money. To a computer country: grows its economy and earns influence (or revolutionary pressure if it is an enemy). To a player: a cash transfer.' },
  military_aid: { label: 'Military aid', help: 'Computer countries only: they must spend it on armies. Earns some influence.' },
  annex: { label: 'Annex (peaceful union)', help: 'An allied computer country within 3 hexes, once your influence reaches its threshold, joins your country with its land and armies.' },
  call_to_arms: { label: 'Call to arms', help: 'Allied computer countries where you have 40+ influence will attack this target next year.' },
};

/**
 * Relationship between two countries.
 * Players vs players: rivals (can fight any time).
 * Computer countries: allies of anyone with the same government, enemies of everyone else.
 * Dictatorships are enemies of everyone.
 */
export function relation(a, b) {
  if (a.id === b.id) return 'self';
  if (a.isHuman && b.isHuman) return 'rival';
  if (a.gov === 'dictatorship' || b.gov === 'dictatorship') return 'enemy';
  return a.gov === b.gov ? 'ally' : 'enemy';
}

export const annexThreshold = hexes => 60 + 6 * hexes;
export const revolutionThreshold = hexes => 80 + 8 * hexes;
export const INFLUENCE_FOR_CALL_TO_ARMS = 40;

/** +1 to every die for each full 2 tech levels you are ahead (max +2). Never negative. */
export function techBonus(myTech, theirTech) {
  return Math.max(0, Math.min(2, Math.trunc((myTech - theirTech) / 2)));
}

export function clampTax(t) {
  const x = Number(t);
  if (!Number.isFinite(x)) return 0.25;
  return Math.min(LIMITS.taxMax, Math.max(LIMITS.taxMin, x));
}

/** Resource revenue for the year, given the finance snapshot and this year's budget. */
export function resourceIncome(fin, budget) {
  const r = Math.max(0, (Number(budget?.resources) || 0) / Math.max(1, fin.gdp));
  return fin.resourceBase * (1 + 1.5 * Math.sqrt(r)) * fin.resourceMult;
}

/**
 * The budget for one year. `fin` comes from the server (finances()), `orders` are the
 * player's orders. Used by the server to enforce the budget and by the client to preview it.
 */
export function budgetSummary(fin, orders) {
  const tax = clampTax(orders.tax);
  const b = orders.budget || {};
  const general = BUDGET_KEYS.reduce((s, k) => s + (Number(b[k]) || 0), 0);
  const builds = (orders.builds || []).reduce((s, x) =>
    s + x.count * (x.type === 'fleet' ? COSTS.fleet : COSTS.army) * fin.buildCostMult, 0);
  const ops = (orders.espionage || []).reduce((s, x) => s + (Number(x.spend) || 0), 0);
  const aid = (orders.diplomacy || []).reduce((s, x) =>
    s + ((x.action === 'aid' || x.action === 'military_aid') ? (Number(x.amount) || 0) : 0), 0);
  const taxIncome = fin.gdp * tax;
  const resInc = resourceIncome(fin, b);
  const income = taxIncome + resInc + fin.tradeIncome;
  const spend = general + builds + ops + aid + fin.upkeep + fin.interest;
  const endTreasury = fin.treasury + income - spend;
  return {
    tax, taxIncome, resourceIncome: resInc, tradeIncome: fin.tradeIncome, income,
    general, builds, ops, aid, upkeep: fin.upkeep, interest: fin.interest, spend,
    endTreasury, debtLimit: -fin.maxDebt, ok: endTreasury >= -fin.maxDebt - 1e-6,
  };
}

export function defaultBudget(gdp) {
  const r = x => Math.round(gdp * x * 10) / 10;
  return { infrastructure: r(0.05), welfare: r(0.055), technology: r(0.035), culture: r(0.01), resources: r(0.01), counterintel: r(0.005) };
}

export const DEFAULT_DOMINATION = { 2: 0.40, 3: 0.36, 4: 0.33, 5: 0.30 };
