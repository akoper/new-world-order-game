import { api, esc, toast } from './api.js';
import { MapRenderer } from './map.js';
import { DicePane } from './dice.js';
import { adjacency, bfsDistances } from '/shared/hex.js';
import {
  GOVERNMENTS, TERRAIN, RESOURCES, COSTS, LIMITS, BUDGET_KEYS, BUDGET_INFO, ESPIONAGE_OPS, DIPLO_ACTIONS,
  budgetSummary, isLandCode, INFLUENCE_FOR_CALL_TO_ARMS,
} from '/shared/rules.js';

const $ = s => document.querySelector(s);
const money = v => {
  const a = Math.abs(v), sign = v < 0 ? '-' : '';
  return a >= 1000 ? `${sign}$${(a / 1000).toFixed(2)}T` : `${sign}$${a.toFixed(a < 10 ? 1 : 0)}B`;
};
const pct = v => `${(v * 100).toFixed(1)}%`;
const govBadge = g => `<span class="badge" style="background:${GOVERNMENTS[g].color}">${GOVERNMENTS[g].name}</span>`;
const REL_LABEL = { self: 'You', ally: 'Ally', enemy: 'Enemy', rival: 'Rival player' };
const REL_CLASS = { ally: 'good', enemy: 'bad', rival: 'bad' };

export class GameScreen {
  constructor(gameId, onExit) {
    this.id = gameId;
    this.onExit = onExit;
    this.view = null;
    this.draft = null;
    this.mode = null;          // { type: 'move', unit: 'army'|'fleet', from, count, targets:Set }
    this.selected = -1;
    this.tab = 'world';
    this.timeOffset = 0;
    this.dirty = false;
    this.listeners = [];
  }

  on(el, ev, fn) { el.addEventListener(ev, fn); this.listeners.push([el, ev, fn]); }

  async start() {
    this.map = new MapRenderer($('#map'), {
      onClick: (h, e) => this.onHexClick(h, e),
      onCancel: () => this.cancelMode(),
    });
    this.dice = new DicePane($('#dice-stage'), $('#dice-count'));
    this.on($('#back-btn'), 'click', () => this.onExit());
    this.on($('#submit-btn'), 'click', () => this.submit(true));
    this.on($('#zoom-in'), 'click', () => this.map.setZoom(this.map.zoom * 1.25));
    this.on($('#zoom-out'), 'click', () => this.map.setZoom(this.map.zoom / 1.25));
    this.on($('#dice-replay'), 'click', () => this.dice.play());
    for (const b of document.querySelectorAll('#map-tools [data-mode]')) {
      this.on(b, 'click', () => {
        document.querySelectorAll('#map-tools [data-mode]').forEach(x => x.classList.toggle('active', x === b));
        this.map.mode = b.dataset.mode;
        this.map.draw();
      });
    }
    for (const b of document.querySelectorAll('.tabs button')) {
      this.on(b, 'click', () => { this.tab = b.dataset.tab; this.renderTabs(); });
    }
    this.on(document, 'keydown', e => { if (e.key === 'Escape') { this.cancelMode(); this.closeModal(); } });
    this.on($('#modal-backdrop'), 'click', e => { if (e.target.id === 'modal-backdrop') this.closeModal(); });
    await this.loadView(true);
    this.poll = setInterval(() => this.checkStatus(), 3000);
    this.tick = setInterval(() => this.renderCountdown(), 1000);
  }

  destroy() {
    clearInterval(this.poll);
    clearInterval(this.tick);
    for (const [el, ev, fn] of this.listeners) el.removeEventListener(ev, fn);
    this.dice.run++;
    this.closeModal();
  }

  // ------------------------------------------------------------------ data
  async loadView(first = false) {
    const v = await api('GET', `/api/games/${this.id}/view`);
    const newTurn = !this.view || this.view.turn !== v.turn;
    this.view = v;
    this.timeOffset = v.game.now - Date.now();
    this.adj = adjacency(v.map.W, v.map.H);
    if (newTurn) {
      this.resetDraft();
      this.mode = null;
      this.selected = -1;
      $('#hex-info').hidden = true;
      $('#mode-banner').hidden = true;
    }
    this.map.setView(v);
    this.renderAll();
    if (newTurn) {
      this.dice.load(v);
      if (!first || v.report) this.dice.play();
      if (!first && v.report) { this.tab = 'report'; this.renderTabs(); toast(`The year ${v.report.year} has ended. Welcome to ${v.year}.`); }
    }
  }

  async checkStatus() {
    try {
      const st = await api('GET', `/api/games/${this.id}/status`);
      this.timeOffset = st.now - Date.now();
      if (st.turn !== this.view.turn || st.status !== this.view.game.status) return this.loadView();
      this.view.ready = st.ready;
      this.view.game.deadline = st.deadline;
      this.renderTopbar();
    } catch (err) {
      if (err.status === 401) this.onExit();
    }
  }

  draftKey() { return `nwo_draft_${this.id}_${this.view.turn}`; }

  resetDraft() {
    const v = this.view, me = v.me;
    const saved = localStorage.getItem(this.draftKey());
    // clean up drafts from older turns
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(`nwo_draft_${this.id}_`) && k !== this.draftKey()) localStorage.removeItem(k);
    }
    if (saved) {
      this.draft = JSON.parse(saved);
      this.dirty = !v.myOrders || JSON.stringify(v.myOrders.orders) !== JSON.stringify(this.normalized());
    } else if (v.myOrders) {
      this.draft = structuredClone(v.myOrders.orders);
      this.dirty = false;
    } else {
      this.draft = { tax: me.tax, budget: { ...me.budget }, builds: [], moves: [], espionage: [], diplomacy: [] };
      this.dirty = true;
    }
  }

  normalized() { return this.draft; }

  changed() {
    this.dirty = true;
    localStorage.setItem(this.draftKey(), JSON.stringify(this.draft));
    this.renderLedger();
    this.renderOrders();
    this.renderTopbar();
    this.updateMapOverlays();
  }

  available(h, type) {
    const u = this.view.units[h];
    if (!u || u.o !== this.view.myId) return 0;
    const have = type === 'army' ? u.a : u.f;
    const used = this.draft.moves.filter(m => m.from === h && m.type === type).reduce((s, m) => s + m.count, 0);
    return have - used;
  }

  // ------------------------------------------------------------------ rendering
  renderAll() {
    this.renderTopbar();
    this.renderLeft();
    this.renderTabs();
    this.updateMapOverlays();
    const w = this.view.winner;
    const wb = $('#winner-banner');
    wb.hidden = !w;
    if (w) {
      const c = this.view.countries[w.countryId];
      wb.innerHTML = c ? `<div style="font-size:28px">🏆</div><strong>${esc(c.name)}</strong> wins!<div class="small-text">It ${esc(w.reason)}.</div>`
        : 'Game over — no winner.';
    }
  }

  renderTopbar() {
    const v = this.view;
    $('#game-name').textContent = v.game.name;
    $('#year-label').textContent = v.winner ? `Final year ${v.year - 1}` : `Year ${v.year} · turn ${v.turn + 1} of ${v.settings.maxTurns}`;
    const humans = v.countries.filter(c => c.isHuman && c.alive);
    $('#ready-chips').innerHTML = humans.map(c => {
      const ready = c.isBot || v.ready.includes(c.id);
      return `<span class="chip ${ready ? 'ready' : ''}" title="${ready ? 'Orders in' : 'Still deciding'}"><span class="swatch" style="background:${c.color}"></span>${esc(c.name)}${ready ? ' ✓' : ''}</span>`;
    }).join('');
    const active = v.game.status === 'active' && v.me.alive;
    $('#submit-btn').disabled = !active;
    const submitted = v.ready.includes(v.myId);
    $('#submit-btn').textContent = submitted && !this.dirty ? 'Orders submitted ✓' : 'Submit orders';
    $('#save-state').textContent = !active ? '' : this.dirty ? (submitted ? 'You have unsubmitted changes' : 'Not submitted yet') : 'Waiting for other players…';
    this.renderCountdown();
  }

  renderCountdown() {
    const v = this.view;
    const el = $('#countdown');
    if (!v || v.game.status !== 'active' || !v.game.deadline) { el.textContent = ''; return; }
    const ms = Math.max(0, v.game.deadline - (Date.now() + this.timeOffset));
    const s = Math.ceil(ms / 1000);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    el.textContent = `⏱ ${h ? h + 'h ' : ''}${m}:${String(sec).padStart(2, '0')}`;
    el.classList.toggle('urgent', s < 30);
    if (s === 0 && !this._deadlinePoke) { this._deadlinePoke = true; setTimeout(() => { this._deadlinePoke = false; this.checkStatus(); }, 1500); }
  }

  renderLeft() {
    const v = this.view, me = v.me, fin = me.fin;
    const lp = $('#left-pane');
    if (!me.alive) {
      lp.innerHTML = `<div class="country-head"><h2>${esc(me.name)}</h2></div><p class="bad">Your country has been eliminated. You can keep watching the world.</p>`;
      return;
    }
    const landShare = me.hexes / v.landTotal;
    const hapColor = me.happiness >= 60 ? 'var(--good)' : me.happiness >= 35 ? 'var(--accent)' : 'var(--bad)';
    lp.innerHTML = `
      <div class="country-head">
        <h2><span class="swatch" style="background:${me.color}"></span>${esc(me.name)}</h2>
        ${govBadge(me.gov)}
      </div>
      <div class="stats">
        <div class="stat"><div class="k">GDP</div><div class="v">${money(me.gdp)}</div></div>
        <div class="stat"><div class="k">Treasury</div><div class="v ${me.treasury < 0 ? 'bad' : ''}">${money(me.treasury)}</div></div>
        <div class="stat"><div class="k">Happiness</div><div class="v">${me.happiness.toFixed(0)}</div><div class="bar"><i style="width:${me.happiness}%;background:${hapColor}"></i></div></div>
        <div class="stat"><div class="k">Technology</div><div class="v">${me.tech.toFixed(2)}</div></div>
        <div class="stat"><div class="k">Armies / Fleets</div><div class="v">${fin.armies} / ${fin.fleets}</div></div>
        <div class="stat"><div class="k">Territory</div><div class="v">${me.hexes} <span class="small-text">(${pct(landShare)})</span></div></div>
        <div class="stat" title="${esc(RESOURCES[1].help)}"><div class="k">Oil · fuels ${fin.supported} units</div><div class="v ${fin.fuelShort ? 'bad' : ''}">${fin.oil}${fin.fuelShort ? ' ⚠' : ''}</div></div>
        <div class="stat" title="${esc(RESOURCES[2].help)}"><div class="k">Metals · build cost</div><div class="v">${fin.metals} <span class="small-text">×${fin.buildCostMult.toFixed(2)}</span></div></div>
        <div class="stat" title="${esc(RESOURCES[3].help)}"><div class="k">Grain</div><div class="v">${fin.grain}</div></div>
        <div class="stat" title="Spreads influence to nearby computer countries"><div class="k">Culture power</div><div class="v">${me.culturePower}</div></div>
      </div>
      <div class="section-title">Budget for ${v.year}</div>
      <label>Tax rate: <strong id="tax-label"></strong>
        <input id="tax" type="range" min="${LIMITS.taxMin * 100}" max="${LIMITS.taxMax * 100}" step="1"></label>
      <div id="budget-rows">${BUDGET_KEYS.map(k => `
        <div class="budget-row" title="${esc(BUDGET_INFO[k].help)}">
          <span>${BUDGET_INFO[k].label} <span class="help-icon">ⓘ</span></span>
          <input type="number" min="0" step="1" data-k="${k}">
          <span class="pct" data-pct="${k}"></span>
        </div>`).join('')}
      </div>
      <div id="ledger"></div>
      <div class="section-title">Orders</div>
      <div id="orders"></div>
      <p class="small-text">Click your hexes on the map to move or build units. Click any country in the World tab for diplomacy and espionage.</p>`;
    const tax = $('#tax');
    tax.value = Math.round(this.draft.tax * 100);
    $('#tax-label').textContent = `${tax.value}%`;
    tax.addEventListener('input', () => { this.draft.tax = +tax.value / 100; $('#tax-label').textContent = `${tax.value}%`; this.changed(); });
    for (const inp of lp.querySelectorAll('#budget-rows input')) {
      inp.value = this.draft.budget[inp.dataset.k] ?? 0;
      inp.addEventListener('input', () => {
        const x = Math.max(0, Number(inp.value) || 0);
        this.draft.budget[inp.dataset.k] = Math.round(x * 10) / 10;
        this.changed();
      });
    }
    this.renderLedger();
    this.renderOrders();
  }

  renderLedger() {
    const v = this.view, fin = v.me.fin;
    if (!fin || !$('#ledger')) return;
    const s = budgetSummary(fin, this.draft);
    for (const k of BUDGET_KEYS) {
      const el = document.querySelector(`[data-pct="${k}"]`);
      if (el) el.textContent = pct((this.draft.budget[k] || 0) / fin.gdp);
    }
    const row = (label, val, cls = '') => `<tr class="${cls}"><td>${label}</td><td>${money(val)}</td></tr>`;
    $('#ledger').innerHTML = `<table class="ledger">
      ${row('Treasury now', fin.treasury)}
      ${row(`Taxes (${(s.tax * 100).toFixed(0)}% of GDP)`, s.taxIncome)}
      ${row('Natural resources', s.resourceIncome)}
      ${s.tradeIncome ? row('Trade with allies', s.tradeIncome) : ''}
      ${row('Programs above', -s.general)}
      ${row('Military upkeep' + (fin.fuelShort ? ' (fuel shortage!)' : ''), -s.upkeep)}
      ${s.builds ? row('New units', -s.builds) : ''}
      ${s.ops ? row('Espionage', -s.ops) : ''}
      ${s.aid ? row('Foreign aid', -s.aid) : ''}
      ${s.interest ? row('Interest on debt', -s.interest) : ''}
      ${row('Treasury at year end', s.endTreasury, 'total')}
    </table>
    <div class="small-text ${s.ok ? '' : 'bad'}">${s.ok ? (s.endTreasury < 0 ? `Borrowing. Debt limit ${money(s.debtLimit)}. Debt over 30% of GDP hurts growth and happiness.` : '') : `Over budget! The limit is ${money(s.debtLimit)}.`}</div>`;
  }

  renderOrders() {
    const v = this.view, d = this.draft;
    const el = $('#orders');
    if (!el) return;
    const items = [];
    const cname = id => esc(v.countries[id]?.name ?? '?');
    d.builds.forEach((b, i) => items.push([`Build ${b.count} ${b.type === 'army' ? 'arm' + (b.count > 1 ? 'ies' : 'y') : 'fleet' + (b.count > 1 ? 's' : '')}`, 'builds', i]));
    d.moves.forEach((m, i) => {
      const o = v.owner[m.to];
      const tgt = v.map.terrain[m.to] === 'o' ? 'sea' : o === v.myId ? 'own land' : o < 0 ? 'unclaimed land' : cname(o);
      const attack = (o >= 0 && o !== v.myId && v.map.terrain[m.to] !== 'o') || (v.units[m.to] && v.units[m.to].o !== v.myId);
      items.push([`${attack ? '⚔ Attack' : 'Move'} ${m.count} ${m.type === 'army' ? 'armies' : 'fleets'} → ${tgt}`, 'moves', i]);
    });
    d.espionage.forEach((e, i) => items.push([`🕵 ${ESPIONAGE_OPS[e.op].label}: ${cname(e.target)} (${money(e.spend)})`, 'espionage', i]));
    d.diplomacy.forEach((x, i) => items.push([`🤝 ${DIPLO_ACTIONS[x.action].label}: ${cname(x.target)}${x.amount ? ` (${money(x.amount)})` : ''}`, 'diplomacy', i]));
    el.innerHTML = items.length ? items.map(([t, list, i]) => `<div class="order-item"><span>${t}</span><button data-list="${list}" data-i="${i}" title="Remove">✕</button></div>`).join('')
      : '<p class="small-text">No orders yet this year.</p>';
    for (const b of el.querySelectorAll('button')) b.addEventListener('click', () => {
      this.draft[b.dataset.list].splice(+b.dataset.i, 1);
      this.changed();
      if (this.selected >= 0) this.showHexInfo(this.selected);
    });
  }

  updateMapOverlays() {
    const v = this.view;
    this.map.arrows = this.draft.moves.map(m => {
      const o = v.owner[m.to];
      const tu = v.units[m.to];
      const attack = (v.map.terrain[m.to] !== 'o' && o >= 0 && o !== v.myId) || (tu && tu.o !== v.myId);
      return { from: m.from, to: m.to, color: attack ? '#ef4444' : '#fde68a' };
    });
    const marks = new Map();
    for (const b of this.draft.builds) marks.set(b.hex, (marks.get(b.hex) || 0) + b.count);
    this.map.buildMarks = [...marks].map(([hex, n]) => ({ hex, text: '+' + n }));
    this.map.selected = this.selected;
    this.map.highlights = this.mode?.targets || null;
    this.map.draw();
  }

  // ------------------------------------------------------------------ right pane
  renderTabs() {
    document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === this.tab));
    const el = $('#tab-content');
    if (this.tab === 'world') el.innerHTML = this.worldHTML();
    else if (this.tab === 'report') el.innerHTML = this.reportHTML();
    else el.innerHTML = HELP_HTML;
    for (const r of el.querySelectorAll('[data-country]')) r.addEventListener('click', () => this.openCountry(+r.dataset.country));
  }

  worldHTML() {
    const v = this.view;
    const scores = v.scores.map(s => {
      const c = v.countries[s.id];
      return `<tr data-country="${c.id}" style="cursor:pointer"><td><span class="swatch" style="background:${c.color}"></span>${esc(c.name)}${c.id === v.myId ? ' (you)' : ''}${c.alive ? '' : ' ✝'}</td>
        <td>${pct(s.landShare)}</td><td>${pct(s.gdpShare)}</td><td><strong>${s.score}</strong></td></tr>`;
    }).join('');
    const rank = { self: 0, rival: 1, ally: 2, enemy: 3 };
    const list = v.countries.filter(c => c.alive && c.id !== v.myId)
      .sort((a, b) => (a.isHuman === b.isHuman ? 0 : a.isHuman ? -1 : 1) || rank[a.relation] - rank[b.relation] || b.hexes - a.hexes);
    const rows = list.map(c => {
      let prog = '';
      if (!c.isHuman && c.relation === 'ally') {
        const p = Math.min(100, c.influence / c.annexAt * 100);
        prog = `<div class="progress" title="Influence ${c.influence} / ${c.annexAt} to annex"><i style="width:${p}%;background:var(--good)"></i></div>`;
      } else if (!c.isHuman && c.gov !== v.me.gov) {
        const p = Math.min(100, c.pressure / c.revolutionAt * 100);
        prog = `<div class="progress" title="Revolutionary pressure toward ${GOVERNMENTS[v.me.gov].name}: ${c.pressure} / ~${c.revolutionAt}"><i style="width:${p}%;background:var(--accent)"></i></div>`;
      }
      const meta = c.isHuman
        ? `Player${c.isBot ? ' (computer)' : ''} · ${c.hexes} hexes · GDP ~${money(c.gdp)} · tech ~${c.tech}${c.intel ? ' · 🕵 intel' : ''}`
        : `${c.hexes} hexes · GDP ~${money(c.gdp)} · ${c.relation === 'ally' ? `influence ${c.influence}/${c.annexAt}` : `pressure ${c.pressure}/${c.revolutionAt}`}`;
      return `<div class="country-row" data-country="${c.id}">
        <span><span class="swatch" style="background:${c.color}"></span>${esc(c.name)}</span>
        <span>${govBadge(c.gov)} <span class="${REL_CLASS[c.relation] || ''} small-text">${REL_LABEL[c.relation]}</span></span>
        <span class="meta">${meta}</span>${prog}</div>`;
    }).join('');
    return `<table class="score-table"><tr><th>Player</th><th>Land</th><th>GDP</th><th>Score</th></tr>${scores}</table>
      <div class="small-text">Win by controlling <strong>${pct(v.settings.dominationPct)}</strong> of all land, by being the last player standing, or with the highest score (60% world GDP share + 40% land share) after ${v.settings.maxTurns} years.</div>
      <div class="section-title">Countries</div>${rows}`;
  }

  reportHTML() {
    const r = this.view.report;
    if (!r) return '<p class="muted">Nothing has happened yet — this is the first year.</p>' + this.fairnessHTML();
    const ev = r.events.map(e => `<div class="event ${e.kind}">${esc(e.text)}</div>`).join('');
    return `<h3>What happened in ${r.year}</h3>${ev || '<p class="muted">A quiet year.</p>'}`;
  }

  fairnessHTML() {
    const v = this.view;
    if (!v.fairness) return '';
    const rows = v.fairness.map((f, k) => {
      const c = v.countries[k];
      return `<tr><td><span class="swatch" style="background:${c.color}"></span>${esc(c.name)}</td><td>${f.hexes}</td><td>${f.resourceValue}</td><td>${f.coast}</td><td>${f.nearbyAllyHexes}/${f.nearbyEnemyHexes}</td><td>${f.nearestRivalDistance}</td></tr>`;
    }).join('');
    return `<div class="section-title">Map fairness check</div>
      <table class="score-table"><tr><th>Player</th><th>Hexes</th><th>Resources</th><th>Coast</th><th title="Hexes of allied / enemy computer countries within 5 hexes">Ally/enemy nearby</th><th title="Distance to nearest rival capital">Rival dist.</th></tr>${rows}</table>
      <div class="small-text">Every player starts with the same land, GDP, treasury, army and technology. Resources are equalized, and computer governments are arranged so nobody gets a much friendlier neighborhood.</div>`;
  }

  // ------------------------------------------------------------------ map interaction
  onHexClick(h) {
    if (this.mode?.type === 'move') {
      if (this.mode.targets.has(h)) {
        this.draft.moves.push({ from: this.mode.from, to: h, count: this.mode.count, type: this.mode.unit });
        const from = this.mode.from;
        this.cancelMode();
        this.changed();
        this.selected = from;
        this.showHexInfo(from);
        return;
      }
      this.cancelMode();
    }
    this.selected = h;
    this.showHexInfo(h);
    this.updateMapOverlays();
  }

  cancelMode() {
    this.mode = null;
    $('#mode-banner').hidden = true;
    $('#map').classList.remove('targeting');
    this.updateMapOverlays();
  }

  moveTargets(from, unit, count) {
    const v = this.view, T = v.map.terrain, me = v.myId;
    const W = v.map.W, H = v.map.H;
    const allyOwned = h => { const o = v.owner[h]; return o >= 0 && o !== me && v.countries[o].relation === 'ally'; };
    const targets = new Set();
    if (unit === 'army') {
      for (const n of this.adj[from]) if (isLandCode(T[n]) && !allyOwned(n)) targets.add(n);
      // amphibious
      const fleets = this.adj[from].reduce((s, x) => s + (T[x] === 'o' && v.units[x]?.o === me ? v.units[x].f : 0), 0);
      if (fleets * COSTS.fleetCapacity >= count) {
        const pass = h => T[h] === 'o' && (!v.units[h] || v.units[h].o === me);
        const starts = this.adj[from].filter(pass);
        const dist = bfsDistances(W, H, starts, LIMITS.amphibRange - 1, pass);
        for (let i = 0; i < W * H; i++) {
          if (!isLandCode(T[i]) || i === from || allyOwned(i)) continue;
          if (this.adj[i].some(x => T[x] === 'o' && dist[x] >= 0)) targets.add(i);
        }
      }
    } else {
      const pass = h => T[h] === 'o' && (!v.units[h] || v.units[h].o === me || v.countries[v.units[h].o].relation !== 'ally');
      const through = h => T[h] === 'o' && (!v.units[h] || v.units[h].o === me);
      const dist = bfsDistances(W, H, [from], LIMITS.fleetRange, through);
      for (let i = 0; i < W * H; i++) if (dist[i] > 0) targets.add(i);
      // can also attack an adjacent-to-reach enemy fleet
      for (let i = 0; i < W * H; i++) {
        if (dist[i] >= 0 && dist[i] < LIMITS.fleetRange) for (const n of this.adj[i]) if (pass(n) && v.units[n] && v.units[n].o !== me) targets.add(n);
      }
    }
    return targets;
  }

  showHexInfo(h) {
    const v = this.view, T = v.map.terrain[h], me = v.myId;
    const el = $('#hex-info');
    const o = v.owner[h];
    const c = o >= 0 ? v.countries[o] : null;
    const u = v.units[h];
    const visible = v.visible[h] === '1';
    const res = v.map.resource[h] ? RESOURCES[v.map.resource[h]] : null;
    let html = `<h3>${TERRAIN[T].name}${res ? ` · <span title="${esc(res.help)}">${res.name}</span>` : ''}${c && c.capital === h ? ' · ★ Capital' : ''}</h3>`;
    if (c) html += `<div><span class="swatch" style="background:${c.color}"></span><a href="#" data-country="${c.id}">${esc(c.name)}</a> ${govBadge(c.gov)} <span class="${REL_CLASS[c.relation] || ''} small-text">${REL_LABEL[c.relation]}</span></div>`;
    else if (isLandCode(T)) html += '<div class="muted">Unclaimed land — move an army in to claim it.</div>';
    if (TERRAIN[T].defense) html += `<div class="small-text">Defender +${TERRAIN[T].defense} per die</div>`;
    if (u) html += `<div>${u.a ? `${u.a} arm${u.a > 1 ? 'ies' : 'y'}` : `${u.f} fleet${u.f > 1 ? 's' : ''}`} of ${esc(v.countries[u.o].name)}</div>`;
    else if (!visible) html += '<div class="small-text">Fog of war — units here are hidden.</div>';

    const acts = [];
    if (v.game.status === 'active' && v.me.alive) {
      const fin = v.me.fin;
      const armyCost = COSTS.army * fin.buildCostMult, fleetCost = COSTS.fleet * fin.buildCostMult;
      const availA = this.available(h, 'army'), availF = this.available(h, 'fleet');
      if (availA > 0) acts.push(`<div class="row"><input type="number" id="mv-count" min="1" max="${availA}" value="${availA}"> <button data-act="move-army">Move / attack with armies</button></div>`);
      if (availF > 0) acts.push(`<div class="row"><input type="number" id="mvf-count" min="1" max="${availF}" value="${availF}"> <button data-act="move-fleet">Move / attack with fleets</button></div>`);
      if (o === me && isLandCode(T) && (!u || u.o === me)) acts.push(`<div class="row"><input type="number" id="ba-count" min="1" max="99" value="1"> <button data-act="build-army" class="secondary">Build armies (${money(armyCost)} each)</button></div>`);
      if (T === 'o' && this.adj[h].some(n => v.owner[n] === me && isLandCode(v.map.terrain[n])) && (!u || u.o === me)) acts.push(`<div class="row"><input type="number" id="bf-count" min="1" max="99" value="1"> <button data-act="build-fleet" class="secondary">Build fleets (${money(fleetCost)} each)</button></div>`);
    }
    if (c && c.id !== me) acts.push(`<button class="secondary" data-country="${c.id}">Diplomacy &amp; espionage…</button>`);
    html += `<div class="actions">${acts.join('')}</div>`;
    el.innerHTML = html;
    el.hidden = false;
    for (const a of el.querySelectorAll('[data-country]')) a.addEventListener('click', e => { e.preventDefault(); this.openCountry(+a.dataset.country); });
    for (const b of el.querySelectorAll('[data-act]')) b.addEventListener('click', () => this.hexAction(h, b.dataset.act));
  }

  hexAction(h, act) {
    const num = id => Math.max(1, Math.floor(Number($(id)?.value) || 1));
    if (act === 'move-army' || act === 'move-fleet') {
      const unit = act === 'move-army' ? 'army' : 'fleet';
      const count = Math.min(num(unit === 'army' ? '#mv-count' : '#mvf-count'), this.available(h, unit));
      const targets = this.moveTargets(h, unit, count);
      if (!targets.size) { toast('No valid destinations from here.', true); return; }
      this.mode = { type: 'move', unit, from: h, count, targets };
      const banner = $('#mode-banner');
      banner.textContent = `Click a highlighted hex to send ${count} ${unit === 'army' ? 'armies' : 'fleets'}. Right-click or Esc to cancel.`;
      banner.hidden = false;
      $('#map').classList.add('targeting');
      this.updateMapOverlays();
    } else if (act === 'build-army' || act === 'build-fleet') {
      const type = act === 'build-army' ? 'army' : 'fleet';
      const count = Math.min(99, num(type === 'army' ? '#ba-count' : '#bf-count'));
      const ex = this.draft.builds.find(b => b.hex === h && b.type === type);
      if (ex) ex.count = Math.min(99, ex.count + count); else this.draft.builds.push({ hex: h, type, count });
      this.changed();
      this.showHexInfo(h);
    }
  }

  // ------------------------------------------------------------------ diplomacy & espionage modal
  openCountry(id) {
    const v = this.view, c = v.countries[id];
    if (!c || id === v.myId) return;
    const me = v.me;
    const lines = [];
    lines.push(`<div>${govBadge(c.gov)} <span class="${REL_CLASS[c.relation] || ''}">${REL_LABEL[c.relation]}</span> · ${c.isHuman ? 'Player' + (c.isBot ? ' (computer)' : '') : 'Computer-controlled'}</div>`);
    lines.push(`<div class="small-text">${c.hexes} hexes · GDP ${c.intel ? '' : '~'}${money(c.gdp)} · tech ${c.intel ? '' : '~'}${c.tech}${c.happinessEst !== undefined ? ` · happiness ~${c.happinessEst}` : ''}</div>`);
    if (c.intel) lines.push(`<div class="small-text good">🕵 Intelligence: treasury ${money(c.treasury)}, happiness ${c.happiness}, ${c.armies} armies, ${c.fleets} fleets.</div>`);
    if (!c.isHuman) {
      if (c.relation === 'ally') lines.push(`<p>Your influence: <strong>${c.influence}</strong> / ${c.annexAt} needed to annex. Influence fades 8% a year. Earn it with aid and culture.</p>`);
      else if (c.gov !== me.gov) lines.push(`<p>Revolutionary pressure toward ${GOVERNMENTS[me.gov].name}: <strong>${c.pressure}</strong> / ~${c.revolutionAt} (lower if its people are unhappy). Raise it with culture, aid and funding revolutionaries. If it flips to your government it becomes your ally.</p>`);
    }
    const options = [];
    const add = (key, label, kind, needsAmount, help) => options.push({ key, label, kind, needsAmount, help });
    add('aid', DIPLO_ACTIONS.aid.label, 'diplomacy', true, DIPLO_ACTIONS.aid.help);
    if (!c.isHuman) add('military_aid', DIPLO_ACTIONS.military_aid.label, 'diplomacy', true, DIPLO_ACTIONS.military_aid.help);
    if (!c.isHuman && c.relation === 'ally') add('annex', DIPLO_ACTIONS.annex.label + (c.influence >= c.annexAt ? ' ✓ ready' : ` (needs ${c.annexAt})`), 'diplomacy', false, DIPLO_ACTIONS.annex.help);
    if (c.relation !== 'ally') add('call_to_arms', DIPLO_ACTIONS.call_to_arms.label, 'diplomacy', false, DIPLO_ACTIONS.call_to_arms.help.replace('40', INFLUENCE_FOR_CALL_TO_ARMS));
    for (const [k, op] of Object.entries(ESPIONAGE_OPS)) {
      if (k === 'coup' && (c.isHuman || c.gov === me.gov)) continue;
      add(k, '🕵 ' + op.label, 'espionage', true, op.help + ' Secret — the target only learns who did it if your agents are caught.');
    }
    this.showModal(`<h3><span><span class="swatch" style="background:${c.color}"></span>${esc(c.name)}</span><button class="secondary small" data-close>✕</button></h3>
      ${lines.join('')}
      <div class="section-title">Add an action for ${v.year}</div>
      <label>Action <select id="act-sel">${options.map(o => `<option value="${o.key}">${esc(o.label)}</option>`).join('')}</select></label>
      <p class="small-text" id="act-help"></p>
      <label id="amt-wrap">Amount ($B) <input id="act-amt" type="number" min="1" step="1" value="20"></label>
      <button id="act-add">Add to orders</button>`);
    const sel = $('#act-sel');
    const upd = () => {
      const o = options.find(x => x.key === sel.value);
      $('#act-help').textContent = o.help;
      $('#amt-wrap').hidden = !o.needsAmount;
    };
    sel.addEventListener('change', upd);
    upd();
    $('#act-add').addEventListener('click', () => {
      const o = options.find(x => x.key === sel.value);
      const amount = Math.round(Math.max(1, Number($('#act-amt').value) || 0) * 10) / 10;
      if (o.kind === 'espionage') this.draft.espionage.push({ op: o.key, target: id, spend: amount });
      else if (o.needsAmount) this.draft.diplomacy.push({ action: o.key, target: id, amount });
      else this.draft.diplomacy.push({ action: o.key, target: id });
      this.changed();
      this.closeModal();
      toast(`Added: ${o.label.replace('🕵 ', '')} → ${c.name}`);
    });
  }

  showModal(html) {
    $('#modal').innerHTML = html;
    $('#modal-backdrop').hidden = false;
    $('#modal [data-close]')?.addEventListener('click', () => this.closeModal());
  }
  closeModal() { $('#modal-backdrop').hidden = true; }

  // ------------------------------------------------------------------ submit
  async submit(ready) {
    const btn = $('#submit-btn');
    btn.disabled = true;
    try {
      await api('POST', `/api/games/${this.id}/orders`, { turn: this.view.turn, orders: this.draft, ready });
      this.dirty = false;
      if (!this.view.ready.includes(this.view.myId)) this.view.ready.push(this.view.myId);
      toast('Orders submitted. You can still change them until the year ends.');
      this.renderTopbar();
      await this.checkStatus();
    } catch (err) {
      toast(err.message + (err.details ? '\n• ' + err.details.join('\n• ') : ''), true);
      if (err.status === 409) this.loadView();
    } finally {
      btn.disabled = false;
      this.renderTopbar();
    }
  }
}

const HELP_HTML = `<div class="help">
<h3>Your goal</h3>
<p>You lead a nation in a randomly generated world. Win by controlling enough of the world's land, by being the last player standing, or by having the highest score (economy + territory) when the final year ends.</p>
<h3>Each turn is one year</h3>
<p>Everyone plans at the same time, in secret. When all players submit (or the timer runs out), every country's orders — including the computer countries' — are carried out together.</p>
<h3>Budget</h3>
<ul>
<li><b>Taxes</b> fund everything, but high taxes make people unhappy and slow growth.</li>
<li><b>Economy</b> grows GDP. <b>Welfare</b> keeps people happy. <b>Technology</b> wins battles later. <b>Culture</b> spreads your influence. <b>Resources</b> raises income from oil, metals and grain. <b>Counter-intelligence</b> stops spies.</li>
<li>You can borrow up to 50% of GDP, but debt costs interest and over 30% hurts the economy.</li>
</ul>
<h3>Allies and enemies</h3>
<p>Computer countries with <b>your form of government are your allies</b>: they trade with you, share resources, and can be <b>annexed peacefully</b> once your influence is high enough. Countries with other governments are <b>enemies</b>: conquer them, or push them into a <b>revolution</b> with culture, aid and secret funding so they become your allies. Military dictatorships are enemies of everyone. Other players are rivals.</p>
<h3>War</h3>
<ul>
<li>Select your hex with armies, choose how many, and click a highlighted target. Armies move 1 hex; fleets move up to 3 sea hexes. Armies can cross the sea if you have 1 fleet per 2 armies next to the starting hex (the attacker gets -1 when landing from the sea).</li>
<li>Battles use dice like Risk: the attacker rolls up to 3, the defender up to 2, and the highest dice are compared in pairs. Ties go to the defender. Mountains and capitals give the defender +1. Every 2 tech levels you are ahead adds +1 to all your dice.</li>
<li>Capturing a computer country's capital conquers the whole country. Losing your own capital costs 20% of your GDP.</li>
<li>Your country fuels 10 units plus 5 per oil field. With too many units for your oil you get -1 on every die and pay more upkeep.</li>
</ul>
<h3>Espionage</h3>
<p>Spy on anyone, including other players: gather intel, sabotage their economy, incite unrest, steal technology, or fund revolutions in computer countries. If your agents are caught, the target finds out who sent them.</p>
<h3>What you can see</h3>
<p>You can see units within 2 hexes of your territory and units, everything in allied countries, and everything in countries you have intelligence on. Other players' finances are secret; their GDP and tech are shown as estimates.</p>
</div>`;
