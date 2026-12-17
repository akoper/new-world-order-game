// Canvas renderer for the hex globe. The map wraps east-west; drag to pan, wheel to zoom.
import { SQRT3, neighbors6 } from '/shared/hex.js';
import { GOVERNMENTS, RESOURCES } from '/shared/rules.js';

const TERRAIN_COLORS = { o: '#1d4370', i: '#e6edf3', p: '#9dbb6b', f: '#4d7c3a', m: '#8b7f72', d: '#d8c38a', t: '#b7c3ae' };
const SHALLOW = '#2a5d8f';
const REL_COLORS = { self: '#f5b942', ally: '#34d399', enemy: '#ef4444', rival: '#fb923c' };
// Edge (pair of corner angles, degrees) for each neighbor direction E, NE, NW, W, SW, SE
const EDGE_ANGLES = [[-30, 30], [-90, -30], [-150, -90], [150, 210], [90, 150], [30, 90]];
const CORNERS = [-90, -30, 30, 90, 150, 210].map(a => [Math.cos(a * Math.PI / 180), Math.sin(a * Math.PI / 180)]);

function shade(hex, amt) {
  // works for #rrggbb and hsl(...)
  if (hex.startsWith('hsl')) {
    const m = /hsl\((\d+),\s*(\d+)%,\s*(\d+)%\)/.exec(hex);
    return `hsl(${m[1]}, ${m[2]}%, ${Math.max(0, Math.min(100, +m[3] + amt * 100))}%)`;
  }
  const n = parseInt(hex.slice(1), 16);
  const f = c => Math.max(0, Math.min(255, Math.round(c + amt * 255)));
  return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
}

export class MapRenderer {
  constructor(canvas, handlers) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.handlers = handlers;          // { onClick(hex), onHover(hex) }
    this.mode = 'political';
    this.zoom = 12;                    // hex radius in CSS pixels
    this.ox = 0; this.oy = 0;          // camera offset in CSS pixels
    this.view = null;
    this.selected = -1;
    this.highlights = null;            // Set of hexes to outline (valid targets)
    this.arrows = [];                  // [{from, to, color}]
    this.buildMarks = [];              // [{hex, text}]
    this.pending = false;
    this._bindInput();
    new ResizeObserver(() => this.resize()).observe(canvas);
  }

  setView(view) {
    const first = !this.view;
    this.view = view;
    const { W, H } = view.map;
    this.W = W; this.H = H;
    if (!this.nb) this.nb = Array.from({ length: W * H }, (_, i) => neighbors6(W, H, i));
    if (first) { this.resize(); this.fit(); this.centerOn(view.me.capital); }
    this.draw();
  }

  resize() {
    const r = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.cw = r.width; this.ch = r.height;
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  fit() {
    if (!this.W) return;
    const zw = this.cw / (SQRT3 * (this.W + 0.5));
    const zh = this.ch / (1.5 * this.H + 0.5);
    this.minZoom = Math.min(zw, zh);
    this.zoom = Math.max(this.minZoom, zh);   // show pole to pole; east-west scrolls around the globe
    this.oy = -(this.ch - (1.5 * this.H + 0.5) * this.zoom) / 2;
  }

  centerOn(hex) {
    const [x, y] = this.center(hex);
    this.ox = x - this.cw / 2;
    if (this.mapHeight() > this.ch) this.oy = y - this.ch / 2;
    this.clampY();
  }

  mapWidth() { return SQRT3 * this.W * this.zoom; }
  mapHeight() { return (1.5 * this.H + 0.5) * this.zoom; }
  clampY() {
    const mh = this.mapHeight();
    if (mh <= this.ch) this.oy = -(this.ch - mh) / 2;
    else this.oy = Math.max(0, Math.min(mh - this.ch, this.oy));
  }

  center(i) {
    const c = i % this.W, r = (i - c) / this.W, z = this.zoom;
    return [z * SQRT3 * (c + 0.5 * (r & 1)) + z * SQRT3 / 2, z * 1.5 * r + z];
  }

  setZoom(z, px = this.cw / 2, py = this.ch / 2) {
    const nz = Math.max(this.minZoom || 4, Math.min(40, z));
    const k = nz / this.zoom;
    this.ox = (this.ox + px) * k - px;
    this.oy = (this.oy + py) * k - py;
    this.zoom = nz;
    this.clampY();
    this.draw();
  }

  hexAt(sx, sy) {
    if (!this.W) return -1;
    const z = this.zoom, mw = this.mapWidth();
    let x = ((sx + this.ox) % mw + mw) % mw, y = sy + this.oy;
    const r0 = Math.round((y - z) / (1.5 * z));
    let best = -1, bd = Infinity;
    for (let r = r0 - 1; r <= r0 + 1; r++) {
      if (r < 0 || r >= this.H) continue;
      const c0 = Math.round((x - z * SQRT3 / 2) / (z * SQRT3) - 0.5 * (r & 1));
      for (let c = c0 - 1; c <= c0 + 1; c++) {
        const cc = ((c % this.W) + this.W) % this.W;
        const i = r * this.W + cc;
        let [hx, hy] = this.center(i);
        let dx = Math.abs(hx - x); dx = Math.min(dx, mw - dx);
        const d = dx * dx + (hy - y) * (hy - y);
        if (d < bd) { bd = d; best = i; }
      }
    }
    return bd <= z * z ? best : -1;
  }

  hexFill(i) {
    const v = this.view, t = v.map.terrain[i];
    if (t === 'o') return this.coastal(i) ? SHALLOW : TERRAIN_COLORS.o;
    if (t === 'i') return TERRAIN_COLORS.i;
    const o = v.owner[i];
    if (this.mode === 'terrain' || o < 0) return o < 0 && this.mode !== 'terrain' ? shade(TERRAIN_COLORS[t], -0.12) : TERRAIN_COLORS[t];
    const c = v.countries[o];
    let col;
    if (this.mode === 'political') col = c.color;
    else if (this.mode === 'government') col = c.isHuman ? GOVERNMENTS[c.gov].color : shade(GOVERNMENTS[c.gov].color, 0.18);
    else col = c.relation === 'self' ? REL_COLORS.self : (REL_COLORS[c.relation] || '#888');
    if (this.mode === 'relations' && !c.isHuman && c.relation !== 'self') col = shade(col, 0.12);
    if (t === 'm') col = shade(col, -0.1);
    else if (t === 'f') col = shade(col, -0.05);
    return col;
  }

  coastal(i) {
    if (!this._coast) {
      const T = this.view.map.terrain;
      this._coast = new Uint8Array(this.W * this.H);
      for (let k = 0; k < this.W * this.H; k++) if (T[k] === 'o' && this.nb[k].some(n => n >= 0 && T[n] !== 'o' && T[n] !== 'i')) this._coast[k] = 1;
    }
    return this._coast[i];
  }

  draw() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => { this.pending = false; this._draw(); });
  }

  _hexPath(ctx, x, y, z) {
    ctx.moveTo(x + CORNERS[0][0] * z, y + CORNERS[0][1] * z);
    for (let k = 1; k < 6; k++) ctx.lineTo(x + CORNERS[k][0] * z, y + CORNERS[k][1] * z);
    ctx.closePath();
  }

  _draw() {
    const ctx = this.ctx, v = this.view;
    ctx.fillStyle = '#0a1a33';
    ctx.fillRect(0, 0, this.cw, this.ch);
    if (!v) return;
    const z = this.zoom, mw = this.mapWidth(), N = this.W * this.H;
    const T = v.map.terrain;
    const firstCopy = Math.floor(this.ox / mw) - 1;
    const copies = [];
    for (let k = firstCopy; k * mw - this.ox < this.cw + mw; k++) copies.push(k * mw - this.ox);
    const zp = z * 1.02; // slight overlap hides seams

    for (const dx of copies) {
      if (dx > this.cw || dx + mw < -z * 2) continue;
      // fills
      for (let i = 0; i < N; i++) {
        const [cx0, cy0] = this.center(i);
        const x = cx0 + dx, y = cy0 - this.oy;
        if (x < -z * 2 || x > this.cw + z * 2 || y < -z * 2 || y > this.ch + z * 2) continue;
        ctx.beginPath();
        this._hexPath(ctx, x, y, zp);
        ctx.fillStyle = this.hexFill(i);
        ctx.fill();
        if (v.visible[i] !== '1' && T[i] !== 'i') { ctx.fillStyle = 'rgba(5,10,25,0.32)'; ctx.fill(); }
      }
      // borders
      ctx.lineCap = 'round';
      for (let i = 0; i < N; i++) {
        const t = T[i];
        if (t === 'o' || t === 'i') continue;
        const [cx0, cy0] = this.center(i);
        const x = cx0 + dx, y = cy0 - this.oy;
        if (x < -z * 2 || x > this.cw + z * 2 || y < -z * 2 || y > this.ch + z * 2) continue;
        const o = v.owner[i];
        const nbs = this.nb[i];
        for (let d = 0; d < 6; d++) {
          const n = nbs[d];
          if (n < 0) continue;
          const tn = T[n], on = v.owner[n];
          const water = tn === 'o' || tn === 'i';
          if (!water && on === o) continue;
          if (!water && n < i && on >= 0 && o >= 0) continue; // draw shared land border once
          const [a1, a2] = EDGE_ANGLES[d];
          ctx.beginPath();
          ctx.moveTo(x + Math.cos(a1 * Math.PI / 180) * z, y + Math.sin(a1 * Math.PI / 180) * z);
          ctx.lineTo(x + Math.cos(a2 * Math.PI / 180) * z, y + Math.sin(a2 * Math.PI / 180) * z);
          const humanEdge = (o >= 0 && v.countries[o].isHuman) || (!water && on >= 0 && v.countries[on].isHuman);
          if (water) { ctx.strokeStyle = 'rgba(15,30,50,0.55)'; ctx.lineWidth = Math.max(1, z * 0.08); }
          else { ctx.strokeStyle = humanEdge ? 'rgba(0,0,0,0.85)' : 'rgba(0,0,0,0.45)'; ctx.lineWidth = Math.max(1, z * (humanEdge ? 0.2 : 0.1)); }
          ctx.stroke();
        }
      }
      this._drawOverlays(dx);
    }
  }

  _drawOverlays(dx) {
    const ctx = this.ctx, v = this.view, z = this.zoom, N = this.W * this.H;
    const inView = (x, y) => x > -z * 2 && x < this.cw + z * 2 && y > -z * 2 && y < this.ch + z * 2;
    // resources
    if (z >= 9) {
      for (let i = 0; i < N; i++) {
        const r = v.map.resource[i];
        if (!r) continue;
        const [cx, cy] = this.center(i);
        const x = cx + dx + z * 0.45, y = cy - this.oy - z * 0.4;
        if (!inView(x, y)) continue;
        ctx.beginPath();
        ctx.arc(x, y, z * 0.18, 0, Math.PI * 2);
        ctx.fillStyle = RESOURCES[r].color;
        ctx.fill();
        ctx.lineWidth = 1; ctx.strokeStyle = '#fffa'; ctx.stroke();
      }
    }
    // capitals
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const c of v.countries) {
      if (!c.alive) continue;
      const [cx, cy] = this.center(c.capital);
      const x = cx + dx, y = cy - this.oy;
      if (!inView(x, y)) continue;
      ctx.font = `${Math.max(10, z * (c.isHuman ? 1.1 : 0.8))}px sans-serif`;
      ctx.fillStyle = c.isHuman ? '#fff' : '#fffc';
      ctx.strokeStyle = '#000'; ctx.lineWidth = 2;
      ctx.strokeText('★', x, y - (v.units[c.capital] ? z * 0.55 : 0));
      ctx.fillText('★', x, y - (v.units[c.capital] ? z * 0.55 : 0));
      if (z >= 14 || (c.isHuman && z >= 8)) {
        ctx.font = `600 ${Math.max(10, z * 0.62)}px system-ui, sans-serif`;
        ctx.lineWidth = 3; ctx.strokeStyle = '#000b';
        ctx.strokeText(c.name, x, y + z * 0.95);
        ctx.fillStyle = '#fff';
        ctx.fillText(c.name, x, y + z * 0.95);
      }
    }
    // units
    for (const [hs, u] of Object.entries(v.units)) {
      const h = +hs;
      const [cx, cy] = this.center(h);
      const x = cx + dx, y = cy - this.oy;
      if (!inView(x, y)) continue;
      const col = v.countries[u.o].color;
      const count = u.a || u.f;
      if (z < 8) {
        ctx.beginPath(); ctx.arc(x, y, Math.max(2, z * 0.35), 0, Math.PI * 2);
        ctx.fillStyle = col; ctx.fill(); ctx.strokeStyle = '#000'; ctx.lineWidth = 1; ctx.stroke();
        continue;
      }
      ctx.beginPath();
      if (u.f) {   // fleet: diamond
        ctx.moveTo(x, y - z * 0.62); ctx.lineTo(x + z * 0.62, y); ctx.lineTo(x, y + z * 0.62); ctx.lineTo(x - z * 0.62, y);
        ctx.closePath();
      } else ctx.arc(x, y, z * 0.55, 0, Math.PI * 2);
      ctx.fillStyle = col; ctx.fill();
      ctx.strokeStyle = u.o === v.myId ? '#fff' : '#000'; ctx.lineWidth = Math.max(1, z * 0.09); ctx.stroke();
      ctx.font = `700 ${Math.max(9, z * 0.62)}px system-ui, sans-serif`;
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 2.5;
      ctx.strokeText(String(count), x, y + 1); ctx.fillText(String(count), x, y + 1);
    }
    // highlights (valid targets)
    if (this.highlights) {
      ctx.strokeStyle = '#f5b942'; ctx.lineWidth = Math.max(1.5, z * 0.12);
      for (const h of this.highlights) {
        const [cx, cy] = this.center(h);
        const x = cx + dx, y = cy - this.oy;
        if (!inView(x, y)) continue;
        ctx.beginPath(); this._hexPath(ctx, x, y, z * 0.85); ctx.stroke();
      }
    }
    // build markers
    for (const b of this.buildMarks) {
      const [cx, cy] = this.center(b.hex);
      const x = cx + dx + z * 0.5, y = cy - this.oy + z * 0.5;
      if (!inView(x, y)) continue;
      ctx.font = `700 ${Math.max(9, z * 0.55)}px system-ui`;
      ctx.lineWidth = 3; ctx.strokeStyle = '#000'; ctx.fillStyle = '#7dd3fc';
      ctx.strokeText(b.text, x, y); ctx.fillText(b.text, x, y);
    }
    // order arrows
    const mw = this.mapWidth();
    for (const a of this.arrows) {
      let [x1, y1] = this.center(a.from), [x2, y2] = this.center(a.to);
      if (x2 - x1 > mw / 2) x2 -= mw; else if (x1 - x2 > mw / 2) x2 += mw;
      x1 += dx; x2 += dx; y1 -= this.oy; y2 -= this.oy;
      if (!inView(x1, y1) && !inView(x2, y2)) continue;
      const ang = Math.atan2(y2 - y1, x2 - x1);
      const ex = x2 - Math.cos(ang) * z * 0.45, ey = y2 - Math.sin(ang) * z * 0.45;
      ctx.strokeStyle = a.color; ctx.fillStyle = a.color; ctx.lineWidth = Math.max(2, z * 0.16);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(ex, ey); ctx.stroke();
      const hl = Math.max(6, z * 0.5);
      ctx.beginPath(); ctx.moveTo(x2 - Math.cos(ang) * z * 0.2, y2 - Math.sin(ang) * z * 0.2);
      ctx.lineTo(ex - Math.cos(ang - 0.5) * hl, ey - Math.sin(ang - 0.5) * hl);
      ctx.lineTo(ex - Math.cos(ang + 0.5) * hl, ey - Math.sin(ang + 0.5) * hl);
      ctx.closePath(); ctx.fill();
    }
    // selection
    if (this.selected >= 0) {
      const [cx, cy] = this.center(this.selected);
      const x = cx + dx, y = cy - this.oy;
      if (inView(x, y)) {
        ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(2, z * 0.15);
        ctx.beginPath(); this._hexPath(ctx, x, y, z * 0.95); ctx.stroke();
      }
    }
  }

  _bindInput() {
    const cv = this.canvas;
    let down = null;
    cv.addEventListener('mousedown', e => { down = { x: e.clientX, y: e.clientY, ox: this.ox, oy: this.oy, moved: false }; });
    window.addEventListener('mousemove', e => {
      if (!down) return;
      const dx = e.clientX - down.x, dy = e.clientY - down.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) down.moved = true;
      if (down.moved) {
        this.ox = down.ox - dx; this.oy = down.oy - dy;
        this.clampY();
        this.draw();
      }
    });
    window.addEventListener('mouseup', e => {
      if (!down) return;
      const wasClick = !down.moved;
      down = null;
      if (wasClick && e.target === cv) {
        const r = cv.getBoundingClientRect();
        const h = this.hexAt(e.clientX - r.left, e.clientY - r.top);
        if (h >= 0) this.handlers.onClick(h, e);
      }
    });
    cv.addEventListener('contextmenu', e => { e.preventDefault(); this.handlers.onCancel?.(); });
    cv.addEventListener('wheel', e => {
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      this.setZoom(this.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
  }
}
