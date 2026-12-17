import { api, setToken, getToken, esc, toast } from './api.js';
import { GameScreen } from './game.js';
import { GOVERNMENTS, PLAYABLE_GOVS } from '/shared/rules.js';

const $ = s => document.querySelector(s);
let me = null;
let lobbyTimer = null;
let game = null;

function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
}

function govOptions(sel) {
  sel.innerHTML = PLAYABLE_GOVS.map(g => `<option value="${g}">${GOVERNMENTS[g].name}</option>`).join('');
  const desc = sel.closest('form, .actions')?.querySelector('.gov-desc');
  const upd = () => { if (desc) desc.textContent = GOVERNMENTS[sel.value].desc; };
  sel.addEventListener('change', upd);
  upd();
}

// ---------- Auth ----------
let authMode = 'login';
for (const b of document.querySelectorAll('#auth-form button')) b.addEventListener('click', () => { authMode = b.dataset.mode; });
$('#auth-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('#auth-error').textContent = '';
  try {
    const r = await api('POST', authMode === 'register' ? '/api/register' : '/api/login',
      { username: f.get('username'), password: f.get('password') });
    setToken(r.token);
    me = r.user;
    route();
  } catch (err) { $('#auth-error').textContent = err.message; }
});
$('#logout-btn').addEventListener('click', async () => {
  try { await api('POST', '/api/logout'); } catch { /* ignore */ }
  setToken(null);
  me = null;
  route();
});

// ---------- Lobby ----------
govOptions($('#create-form .gov-select'));
$('#create-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = new FormData(e.target);
  $('#create-error').textContent = '';
  try {
    await api('POST', '/api/games', {
      name: f.get('name'), countryName: f.get('countryName'), gov: f.get('gov'),
      settings: {
        maxPlayers: +f.get('maxPlayers'), aiDensity: f.get('aiDensity'), land: f.get('land'),
        maxTurns: +f.get('maxTurns'), turnSeconds: +f.get('turnSeconds'),
        dominationPct: f.get('dominationPct') ? +f.get('dominationPct') : null,
        fillBots: f.get('fillBots') === 'on',
      },
    });
    e.target.reset();
    govOptions($('#create-form .gov-select'));
    loadLobby();
  } catch (err) { $('#create-error').textContent = err.message; }
});

const SETTING_LABELS = {
  aiDensity: { few: 'few computer countries', normal: 'normal computer countries', many: 'many computer countries' },
  land: { low: 'mostly ocean', normal: 'normal land', high: 'lots of land' },
};

async function loadLobby() {
  let games;
  try { games = await api('GET', '/api/games'); } catch (err) { if (err.status === 401) { setToken(null); return route(); } return; }
  const el = $('#game-list');
  if (!games.length) { el.innerHTML = '<p class="muted">No games yet. Create one!</p>'; return; }
  // Don't clobber a join form the user is filling in
  if (el.contains(document.activeElement) && document.activeElement.tagName !== 'BUTTON') return;
  el.innerHTML = games.map(g => {
    const s = g.settings;
    const seats = g.seats.map(x => `<div class="seat"><span class="badge" style="background:${GOVERNMENTS[x.gov].color}">${GOVERNMENTS[x.gov].name}</span>
      ${esc(x.countryName)} <span class="muted">— ${esc(x.player)}${x.you ? ' (you)' : ''}</span></div>`).join('');
    let actions = '';
    if (g.status === 'lobby') {
      if (!g.mine && g.seats.length < s.maxPlayers) {
        actions = `<div class="actions" data-join="${g.id}">
          <label>Country name <input class="cn" maxlength="30"></label>
          <label>Government <select class="gov-select"></select></label>
          <button data-action="join">Join</button></div>`;
      } else if (g.mine) {
        actions = `<div class="actions">${g.isHost ? `<button data-action="start" data-id="${g.id}">Start game</button>` : '<span class="muted">Waiting for the host to start…</span>'}
          <button class="secondary" data-action="leave" data-id="${g.id}">${g.isHost ? 'Delete' : 'Leave'}</button></div>`;
      }
    } else if (g.mine) {
      actions = `<div class="actions"><button data-action="enter" data-id="${g.id}">${g.status === 'finished' ? 'View result' : 'Enter game'}</button></div>`;
    }
    const status = g.status === 'lobby' ? `Waiting for players (${g.seats.length}/${s.maxPlayers})`
      : g.status === 'active' ? `In progress — year ${2026 + g.turn}` : 'Finished';
    return `<div class="game-card">
      <h3>${esc(g.name)} <span class="small-text">${status}</span></h3>
      <div class="small-text">${s.maxPlayers} players · ${SETTING_LABELS.aiDensity[s.aiDensity]} · ${SETTING_LABELS.land[s.land]} · ${s.maxTurns} years · ${Math.round(s.turnSeconds / 60)} min/turn${s.fillBots ? ' · bots fill empty seats' : ''}</div>
      <div class="seats">${seats}</div>${actions}</div>`;
  }).join('');
  for (const sel of el.querySelectorAll('.gov-select')) govOptions(sel);
}

$('#game-list').addEventListener('click', async e => {
  const b = e.target.closest('button[data-action]');
  if (!b) return;
  try {
    if (b.dataset.action === 'join') {
      const box = b.closest('[data-join]');
      await api('POST', `/api/games/${box.dataset.join}/join`, { countryName: box.querySelector('.cn').value, gov: box.querySelector('.gov-select').value });
    } else if (b.dataset.action === 'start') {
      b.disabled = true;
      b.textContent = 'Generating world…';
      await api('POST', `/api/games/${b.dataset.id}/start`);
      location.hash = '#game/' + b.dataset.id;
      return;
    } else if (b.dataset.action === 'leave') {
      await api('POST', `/api/games/${b.dataset.id}/leave`);
    } else if (b.dataset.action === 'enter') {
      location.hash = '#game/' + b.dataset.id;
      return;
    }
    loadLobby();
  } catch (err) { toast(err.message, true); b.disabled = false; }
});

// ---------- Routing ----------
async function route() {
  clearInterval(lobbyTimer);
  if (game) { game.destroy(); game = null; }
  if (!getToken()) { show('auth-screen'); return; }
  if (!me) {
    try { me = (await api('GET', '/api/me')).user; } catch { setToken(null); show('auth-screen'); return; }
  }
  const m = /^#game\/([\w-]+)$/.exec(location.hash);
  if (m) {
    show('game-screen');
    game = new GameScreen(m[1], () => { location.hash = ''; });
    try { await game.start(); } catch (err) { toast(err.message, true); location.hash = ''; }
    return;
  }
  show('lobby-screen');
  $('#lobby-user').textContent = me.username;
  loadLobby();
  lobbyTimer = setInterval(loadLobby, 5000);
}

window.addEventListener('hashchange', route);
route();
