// Plays a whole game with bots in every seat, to test the engine and tune balance.
// Usage: node tools/simulate.js [players=4] [seed=1] [land=normal] [aiDensity=normal] [maxTurns=25]
import { generateWorld } from '../server/game/mapgen.js';
import { createInitialState, resolveTurn } from '../server/game/engine.js';
import { makeRng } from '../server/game/rng.js';
import { PLAYABLE_GOVS } from '../shared/rules.js';

const [n = 4, seed = 1, land = 'normal', aiDensity = 'normal', maxTurns = 25] = process.argv.slice(2);
const players = +n;
const settings = { land, aiDensity, maxTurns: +maxTurns };
const seats = Array.from({ length: players }, (_, i) => ({ seat: i, gov: PLAYABLE_GOVS[i % 3], countryName: 'Player' + (i + 1), isBot: true }));

let t0 = Date.now();
const world = generateWorld(settings, seats, +seed);
console.log(`Map ${world.W}x${world.H}, land ${world.meta.landHexes} (${(world.meta.landRatio * 100).toFixed(0)}%), player size ${world.meta.playerSize}, ${world.ai.length} computer countries, ${world.meta.attempts} attempt(s), ${Date.now() - t0}ms`);
console.table(world.meta.fairness);

let state = createInitialState(world, seats, settings, makeRng(+seed + 99));
console.log('state size', (JSON.stringify(state).length / 1024).toFixed(0), 'KB');
while (!state.winner) {
  t0 = Date.now();
  const res = resolveTurn(state, {}, makeRng(+seed * 1000 + state.turn));
  state = res.state;
  const r = res.report;
  const humans = state.countries.filter(c => c.isHuman);
  const unitsOf = id => Object.values(state.units).filter(u => u.o === id).reduce((s, u) => s + u.a, 0);
  const line = humans.map(c => {
    const sc = state.scores.find(x => x.id === c.id);
    return `${c.name}${c.alive ? '' : '(X)'} land ${(sc.landShare * 100).toFixed(1)}% gdp ${c.gdp.toFixed(0)} $${c.treasury.toFixed(0)} hap ${c.happiness.toFixed(0)} tech ${c.tech.toFixed(1)} arm ${unitsOf(c.id)}`;
  }).join(' | ');
  const aiAlive = state.countries.filter(c => !c.isHuman && c.alive).length;
  console.log(`Y${r.year} ${Date.now() - t0}ms battles ${r.battles.length} revs ${r.revolutions.filter(x => x.success).length}/${r.revolutions.length} ai ${aiAlive} :: ${line}`);
  for (const e of r.events) if (e.kind === 'major') console.log('   *', e.text);
}
console.log('WINNER:', state.winner);
