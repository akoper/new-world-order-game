// Animated battle dice. The rolls themselves come from the server (rolled with a secret
// seed); this pane just plays them back so players can watch their battles.
import { esc } from './api.js';
import { TERRAIN } from '/shared/rules.js';

const PIPS = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
const dieHTML = (n, cls) => `<div class="die ${cls}">${Array.from({ length: 9 }, (_, k) => PIPS[n].includes(k) ? '<i></i>' : '<span></span>').join('')}</div>`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class DicePane {
  constructor(stage, countEl) {
    this.stage = stage;
    this.countEl = countEl;
    this.battles = [];
    this.revolutions = [];
    this.run = 0;
  }

  load(view) {
    this.view = view;
    this.battles = view.report?.battles || [];
    this.revolutions = (view.report?.revolutions || []);
    const mine = this.battles.filter(b => b.attacker === view.myId || b.defender === view.myId);
    // Play yours first
    this.battles = [...mine, ...this.battles.filter(b => !mine.includes(b))];
    this.countEl.textContent = this.battles.length ? `${this.battles.length} battle(s) seen` : '';
    if (!this.battles.length && !this.revolutions.length) {
      this.stage.innerHTML = '<p class="small-text">No battles you could see last year.</p>';
    }
  }

  async play() {
    const run = ++this.run;
    const items = [...this.battles.slice(0, 8).map(b => ({ kind: 'battle', b })), ...this.revolutions.slice(0, 3).map(r => ({ kind: 'rev', r }))];
    for (const it of items) {
      if (run !== this.run) return;
      if (it.kind === 'battle') await this.playBattle(it.b, run);
      else await this.playRevolution(it.r, run);
      await sleep(900);
    }
    if (run === this.run && items.length) this.renderList();
  }

  name(id) { return this.view.countries[id]?.name ?? '?'; }

  async playBattle(b, run) {
    const T = this.view.map.terrain[b.hex];
    const where = T === 'o' ? 'at sea' : `in the ${TERRAIN[T].name.toLowerCase()}`;
    const mods = (m) => m ? `<span class="mod">${m > 0 ? '+' : ''}${m} per die</span>` : '';
    let a = b.aUnits, d = b.dUnits + b.militia;
    const rounds = b.rounds;
    const shown = rounds.length > 6 ? [...rounds.slice(0, 3), null, ...rounds.slice(-2)] : rounds;
    for (const rd of shown) {
      if (run !== this.run) return;
      if (rd === null) {   // skip the middle of long battles
        const skipped = rounds.slice(3, rounds.length - 2);
        for (const s of skipped) { a -= s.al; d -= s.dl; }
        continue;
      }
      const head = `<div class="battle-title"><strong>${esc(this.name(b.attacker))}</strong> attacks <strong>${esc(this.name(b.defender))}</strong> ${where}${b.amphib ? ' (from the sea)' : ''}</div>`;
      const rowsRolling = `
        <div class="dice-row"><span class="who">Attacker ${a}</span>${rd.a.map(() => dieHTML(1 + Math.floor(Math.random() * 6), 'att rolling')).join('')} ${mods(b.aMod)}</div>
        <div class="dice-row"><span class="who">Defender ${d}</span>${rd.d.map(() => dieHTML(1 + Math.floor(Math.random() * 6), 'def rolling')).join('')} ${mods(b.dMod)}</div>`;
      this.stage.innerHTML = head + rowsRolling;
      for (let k = 0; k < 4; k++) {
        await sleep(90);
        if (run !== this.run) return;
        for (const el of this.stage.querySelectorAll('.die.rolling')) {
          const n = 1 + Math.floor(Math.random() * 6);
          el.innerHTML = Array.from({ length: 9 }, (_, j) => PIPS[n].includes(j) ? '<i></i>' : '<span></span>').join('');
        }
      }
      // settle on the real dice; dim the losers of each comparison
      const pairs = Math.min(rd.a.length, rd.d.length);
      const aCls = rd.a.map((v, i) => i < pairs && !(v + b.aMod > rd.d[i] + b.dMod) ? 'att lost' : 'att');
      const dCls = rd.d.map((v, i) => i < pairs && (rd.a[i] + b.aMod > v + b.dMod) ? 'def lost' : 'def');
      a -= rd.al; d -= rd.dl;
      this.stage.innerHTML = head + `
        <div class="dice-row"><span class="who">Attacker ${a}</span>${rd.a.map((v, i) => dieHTML(v, aCls[i])).join('')} ${mods(b.aMod)}</div>
        <div class="dice-row"><span class="who">Defender ${d}</span>${rd.d.map((v, i) => dieHTML(v, dCls[i])).join('')} ${mods(b.dMod)}</div>
        <div class="small-text">Attacker lost ${rd.al}, defender lost ${rd.dl}. Ties go to the defender.</div>`;
      await sleep(650);
    }
    if (run !== this.run) return;
    const winner = b.winner === 'attacker' ? this.name(b.attacker) : this.name(b.defender);
    this.stage.insertAdjacentHTML('beforeend', `<div class="battle-result ${b.winner === 'attacker' ? 'bad' : 'good'}">${esc(winner)} wins — attacker ${b.aUnits}→${b.aLeft}, defender ${b.dUnits}→${b.dLeft}${b.militia ? ` (+${b.militia} capital militia)` : ''}</div>`);
  }

  async playRevolution(r, run) {
    const c = this.view.countries[r.country];
    this.stage.innerHTML = `<div class="battle-title"><strong>Revolution in ${esc(c.name)}!</strong> Needs ${r.need}+ on two dice${r.bonus ? ` (+${r.bonus} popular support)` : ''}</div>
      <div class="dice-row"><span class="who">Rebels</span>${r.dice.map(() => dieHTML(1, 'att rolling')).join('')}</div>`;
    for (let k = 0; k < 5; k++) {
      await sleep(90);
      if (run !== this.run) return;
      for (const el of this.stage.querySelectorAll('.die.rolling')) {
        const n = 1 + Math.floor(Math.random() * 6);
        el.innerHTML = Array.from({ length: 9 }, (_, j) => PIPS[n].includes(j) ? '<i></i>' : '<span></span>').join('');
      }
    }
    this.stage.innerHTML = this.stage.innerHTML.replace(/<div class="dice-row">[\s\S]*$/, '') +
      `<div class="dice-row"><span class="who">Rebels</span>${r.dice.map(v => dieHTML(v, 'att')).join('')}</div>
       <div class="battle-result">${r.success ? `Success — now a ${r.to}` : 'The uprising was crushed'}</div>`;
  }

  renderList() {
    const v = this.view;
    this.stage.innerHTML = this.battles.slice(0, 12).map(b => {
      const mine = b.attacker === v.myId || b.defender === v.myId;
      const youWon = (b.winner === 'attacker' && b.attacker === v.myId) || (b.winner === 'defender' && b.defender === v.myId);
      return `<div class="small-text ${mine ? (youWon ? 'good' : 'bad') : ''}">⚔ ${esc(this.name(b.attacker))} (${b.aUnits}) vs ${esc(this.name(b.defender))} (${b.dUnits + b.militia}) — ${b.winner === 'attacker' ? 'captured' : 'held'}</div>`;
    }).join('') + (this.battles.length > 12 ? `<div class="small-text">…and ${this.battles.length - 12} more</div>` : '');
  }
}
