// Game lifecycle: lobby -> active -> finished. Stateless across requests (state lives in the
// database), so it runs fine on Cloud Run with several instances. A turn resolves when all
// human players have marked their orders ready, or when the turn timer runs out (checked
// whenever anyone polls).

import { randomUUID, randomBytes } from 'node:crypto';
import { HttpError } from './errors.js';
import { generateWorld } from './game/mapgen.js';
import { createInitialState, resolveTurn } from './game/engine.js';
import { buildContext, validateOrders } from './game/core.js';
import { buildView } from './game/view.js';
import { makeRng, seedFrom } from './game/rng.js';
import { makeNamer } from './game/names.js';
import { PLAYABLE_GOVS } from '../shared/rules.js';

const clean = (s, max) => String(s ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);
const pick = (v, allowed, dflt) => allowed.includes(v) ? v : dflt;
const clampInt = (v, lo, hi, dflt) => { const x = Math.round(Number(v)); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : dflt; };

function parseSettings(b) {
  const dom = Number(b?.dominationPct);
  return {
    maxPlayers: clampInt(b?.maxPlayers, 2, 5, 4),
    aiDensity: pick(b?.aiDensity, ['few', 'normal', 'many'], 'normal'),
    land: pick(b?.land, ['low', 'normal', 'high'], 'normal'),
    maxTurns: clampInt(b?.maxTurns, 5, 60, 25),
    turnSeconds: clampInt(b?.turnSeconds, 60, 7 * 86400, 300),
    dominationPct: Number.isFinite(dom) && dom >= 0.2 && dom <= 0.7 ? dom : null,
    fillBots: !!b?.fillBots,
    entryFee: 0, // payments not enabled yet (see README)
  };
}

export function createGameService(db) {
  const locks = new Map();
  const cache = new Map(); // gameId -> { turn, state, report }

  async function getGame(id) {
    if (typeof id !== 'string' || id.length > 64) throw new HttpError(404, 'Game not found');
    const g = await db.get('SELECT * FROM games WHERE id = ?', [id]);
    if (!g) throw new HttpError(404, 'Game not found');
    g.settings = JSON.parse(g.settings);
    return g;
  }

  async function loadSnapshot(gameId, turn) {
    const c = cache.get(gameId);
    if (c && c.turn === turn) return c;
    const row = await db.get('SELECT state, report FROM snapshots WHERE game_id = ? AND turn = ?', [gameId, turn]);
    if (!row) throw new HttpError(500, 'Missing game state');
    const v = { turn, state: JSON.parse(row.state), report: row.report ? JSON.parse(row.report) : null };
    cache.set(gameId, v);
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    return v;
  }

  async function mySeat(gameId, userId) {
    return db.get('SELECT seat, gov, country_name FROM seats WHERE game_id = ? AND user_id = ?', [gameId, userId]);
  }

  async function seatsOf(gameIds) {
    if (!gameIds.length) return [];
    return db.all(`SELECT s.game_id, s.seat, s.user_id, s.gov, s.country_name, s.is_bot, u.username
      FROM seats s LEFT JOIN users u ON u.id = s.user_id
      WHERE s.game_id IN (${gameIds.map(() => '?').join(',')}) ORDER BY s.seat`, gameIds);
  }

  async function maybeResolve(game) {
    if (game.status !== 'active') return game;
    if (locks.has(game.id)) return locks.get(game.id);
    const p = (async () => {
      try {
        const snap = await loadSnapshot(game.id, game.turn);
        const rows = await db.all('SELECT country_id, orders, ready FROM orders WHERE game_id = ? AND turn = ?', [game.id, game.turn]);
        const readyIds = new Set(rows.filter(r => r.ready).map(r => r.country_id));
        const humans = snap.state.countries.filter(c => c.isHuman && !c.isBot && c.alive);
        const allReady = humans.every(c => readyIds.has(c.id));
        if (!allReady && Date.now() < game.deadline) return game;

        const submitted = {};
        for (const r of rows) submitted[r.country_id] = JSON.parse(r.orders);
        const rng = makeRng(seedFrom(game.secret, 'turn', game.turn));
        const { state, report, orders } = resolveTurn(snap.state, submitted, rng);
        const nextTurn = game.turn + 1;
        const finished = !!state.winner;
        const deadline = finished ? null : Date.now() + game.settings.turnSeconds * 1000;
        const now = Date.now();
        const ok = await db.tx(async q => {
          const r = await q.run('UPDATE games SET turn = ?, deadline = ?, status = ?, winner = ? WHERE id = ? AND turn = ? AND status = ?',
            [nextTurn, deadline, finished ? 'finished' : 'active', finished ? JSON.stringify(state.winner) : null, game.id, game.turn, 'active']);
          if (r.changes !== 1) return false; // another server instance resolved it first
          await q.run('INSERT INTO snapshots (game_id, turn, state, report, created_at) VALUES (?, ?, ?, ?, ?)',
            [game.id, nextTurn, JSON.stringify(state), JSON.stringify(report), now]);
          for (const [cid, o] of Object.entries(orders)) {
            await q.run(`INSERT INTO orders (game_id, turn, country_id, orders, ready, submitted_at) VALUES (?, ?, ?, ?, 1, ?)
              ON CONFLICT (game_id, turn, country_id) DO UPDATE SET orders = excluded.orders`,
              [game.id, game.turn, Number(cid), JSON.stringify(o), now]);
          }
          return true;
        });
        if (ok) cache.set(game.id, { turn: nextTurn, state, report });
        return getGame(game.id);
      } finally {
        locks.delete(game.id);
      }
    })();
    locks.set(game.id, p);
    return p;
  }

  return {
    async list(user) {
      const games = await db.all(`SELECT id, name, status, settings, turn, host_id, winner, created_at FROM games
        WHERE status = 'lobby' OR id IN (SELECT game_id FROM seats WHERE user_id = ?)
        ORDER BY created_at DESC LIMIT 100`, [user.id]);
      const seats = await seatsOf(games.map(g => g.id));
      return games.map(g => {
        const s = seats.filter(x => x.game_id === g.id);
        const settings = JSON.parse(g.settings);
        return {
          id: g.id, name: g.name, status: g.status, turn: g.turn, settings,
          isHost: g.host_id === user.id,
          mine: s.some(x => x.user_id === user.id),
          winner: g.winner ? JSON.parse(g.winner) : null,
          seats: s.map(x => ({ seat: x.seat, player: x.is_bot ? 'Computer' : x.username, countryName: x.country_name, gov: x.gov, isBot: !!x.is_bot, you: x.user_id === user.id })),
        };
      });
    },

    async create(user, body) {
      const name = clean(body?.name, 40) || `${user.username}'s game`;
      const settings = parseSettings(body?.settings);
      const id = randomUUID();
      await db.tx(async q => {
        await q.run('INSERT INTO games (id, name, host_id, status, settings, turn, secret, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)',
          [id, name, user.id, 'lobby', JSON.stringify(settings), randomBytes(32).toString('hex'), Date.now()]);
        await q.run('INSERT INTO seats (game_id, seat, user_id, gov, country_name, is_bot) VALUES (?, 0, ?, ?, ?, 0)',
          [id, user.id, pick(body?.gov, PLAYABLE_GOVS, 'democracy'), clean(body?.countryName, 30) || `${user.username}land`]);
      });
      return { id };
    },

    async join(user, gameId, body) {
      const g = await getGame(gameId);
      if (g.status !== 'lobby') throw new HttpError(409, 'This game has already started');
      if (await mySeat(gameId, user.id)) throw new HttpError(409, 'You already joined this game');
      // (Payments would be checked here before giving the seat; see README.)
      await db.tx(async q => {
        const seats = await q.all('SELECT seat FROM seats WHERE game_id = ?', [gameId]);
        if (seats.length >= g.settings.maxPlayers) throw new HttpError(409, 'Game is full');
        const used = new Set(seats.map(s => s.seat));
        let seat = 0;
        while (used.has(seat)) seat++;
        await q.run('INSERT INTO seats (game_id, seat, user_id, gov, country_name, is_bot) VALUES (?, ?, ?, ?, ?, 0)',
          [gameId, seat, user.id, pick(body?.gov, PLAYABLE_GOVS, 'democracy'), clean(body?.countryName, 30) || `${user.username}land`]);
      });
      return { ok: true };
    },

    async leave(user, gameId) {
      const g = await getGame(gameId);
      if (g.status !== 'lobby') throw new HttpError(409, 'You can only leave before the game starts');
      if (g.host_id === user.id) {
        await db.tx(async q => {
          await q.run('DELETE FROM seats WHERE game_id = ?', [gameId]);
          await q.run('DELETE FROM games WHERE id = ?', [gameId]);
        });
      } else {
        await db.run('DELETE FROM seats WHERE game_id = ? AND user_id = ?', [gameId, user.id]);
      }
      return { ok: true };
    },

    async start(user, gameId) {
      const g = await getGame(gameId);
      if (g.host_id !== user.id) throw new HttpError(403, 'Only the host can start the game');
      if (g.status !== 'lobby') throw new HttpError(409, 'Game already started');
      let seats = await db.all('SELECT seat, user_id, gov, country_name, is_bot FROM seats WHERE game_id = ? ORDER BY seat', [gameId]);
      const rng = makeRng(seedFrom(g.secret, 'init'));
      const bots = [];
      if (g.settings.fillBots) {
        const namer = makeNamer(makeRng(seedFrom(g.secret, 'botnames')));
        const used = new Set(seats.map(s => s.seat));
        for (let seat = 0; seats.length + bots.length < g.settings.maxPlayers; seat++) {
          if (used.has(seat)) continue;
          bots.push({ seat, user_id: null, gov: rng.pick(PLAYABLE_GOVS), country_name: namer(), is_bot: 1 });
        }
      }
      seats = [...seats, ...bots].sort((a, b) => a.seat - b.seat);
      if (seats.length < 2) throw new HttpError(400, 'Need at least 2 countries: wait for players or turn on "fill empty seats with computer players"');
      const seatList = seats.map(s => ({ seat: s.seat, gov: s.gov, countryName: s.country_name, isBot: !!s.is_bot }));
      let world;
      try { world = generateWorld(g.settings, seatList, seedFrom(g.secret, 'map')); }
      catch (e) { throw new HttpError(500, e.message); }
      const state = createInitialState(world, seatList, g.settings, rng);
      const now = Date.now();
      await db.tx(async q => {
        const r = await q.run("UPDATE games SET status = 'active', turn = 0, deadline = ? WHERE id = ? AND status = 'lobby'",
          [now + g.settings.turnSeconds * 1000, gameId]);
        if (r.changes !== 1) throw new HttpError(409, 'Game already started');
        for (const b of bots) {
          await q.run('INSERT INTO seats (game_id, seat, user_id, gov, country_name, is_bot) VALUES (?, ?, NULL, ?, ?, 1)', [gameId, b.seat, b.gov, b.country_name]);
        }
        await q.run('INSERT INTO snapshots (game_id, turn, state, report, created_at) VALUES (?, 0, ?, NULL, ?)', [gameId, JSON.stringify(state), now]);
      });
      return { ok: true };
    },

    async status(user, gameId) {
      let g = await getGame(gameId);
      const seat = await mySeat(gameId, user.id);
      if (!seat) throw new HttpError(403, 'You are not in this game');
      g = await maybeResolve(g);
      const ready = g.status === 'active'
        ? (await db.all('SELECT country_id FROM orders WHERE game_id = ? AND turn = ? AND ready = 1', [gameId, g.turn])).map(r => r.country_id)
        : [];
      return { status: g.status, turn: g.turn, deadline: g.deadline, now: Date.now(), ready };
    },

    async view(user, gameId) {
      let g = await getGame(gameId);
      const seat = await mySeat(gameId, user.id);
      if (!seat) throw new HttpError(403, 'You are not in this game');
      if (g.status === 'lobby') throw new HttpError(409, 'The game has not started yet');
      g = await maybeResolve(g);
      const snap = await loadSnapshot(g.id, g.turn);
      const cid = snap.state.countries.findIndex(c => c.isHuman && c.seat === seat.seat);
      const view = buildView(snap.state, cid, snap.report);
      const mine = await db.get('SELECT orders, ready FROM orders WHERE game_id = ? AND turn = ? AND country_id = ?', [g.id, g.turn, cid]);
      const ready = (await db.all('SELECT country_id FROM orders WHERE game_id = ? AND turn = ? AND ready = 1', [g.id, g.turn])).map(r => r.country_id);
      return {
        ...view,
        game: { id: g.id, name: g.name, status: g.status, turn: g.turn, deadline: g.deadline, now: Date.now(), settings: g.settings },
        myOrders: mine ? { orders: JSON.parse(mine.orders), ready: !!mine.ready } : null,
        ready,
      };
    },

    async submitOrders(user, gameId, body) {
      const g = await getGame(gameId);
      if (g.status !== 'active') throw new HttpError(409, 'Game is not active');
      if (body?.turn !== g.turn) throw new HttpError(409, 'That year has already been resolved; reload to see the new year');
      const seat = await mySeat(gameId, user.id);
      if (!seat) throw new HttpError(403, 'You are not in this game');
      const snap = await loadSnapshot(g.id, g.turn);
      const cid = snap.state.countries.findIndex(c => c.isHuman && c.seat === seat.seat);
      if (!snap.state.countries[cid].alive) throw new HttpError(409, 'Your country has been eliminated');
      if (JSON.stringify(body?.orders ?? {}).length > 100_000) throw new HttpError(413, 'Orders too large');
      const { errors, orders, summary } = validateOrders(snap.state, buildContext(snap.state), cid, body.orders);
      if (errors.length) throw new HttpError(400, 'Some orders are not allowed', errors);
      await db.run(`INSERT INTO orders (game_id, turn, country_id, orders, ready, submitted_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (game_id, turn, country_id) DO UPDATE SET orders = excluded.orders, ready = excluded.ready, submitted_at = excluded.submitted_at`,
        [g.id, g.turn, cid, JSON.stringify(orders), body.ready ? 1 : 0, Date.now()]);
      await maybeResolve(g);
      return { ok: true, summary };
    },
  };
}
