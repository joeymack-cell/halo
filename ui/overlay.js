// Click-through drawing layer. Receives shapes already converted to this window's pixels.
// Everything is drawn in sequence, as if by hand: strokes trace themselves, text is written out,
// and nothing is allowed to land on top of something else.
const NS = 'http://www.w3.org/2000/svg';
const ACCENT = '#E8704A';
const MARGIN = 24;   // clear space kept from the screen edges
const GAP = 12;      // clear space kept between any two notes or cards
const layer = document.getElementById('shapes');
const fx = document.getElementById('fx');
const glow = document.getElementById('glow');
const chip = document.getElementById('chip');
const cardsEl = document.getElementById('cards');
let fadeTimer = null;
let T = 0;           // where the current drawing sequence has got to, in ms
let taken = [];      // rectangles already occupied: [x, y, w, h]

const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
};

// Only accept colours the browser itself recognises, so a shape can never inject markup or CSS.
function safeColor(c) {
  if (!c || typeof c !== 'string') return ACCENT;
  const s = new Option().style; s.color = c;
  return s.color ? c : ACCENT;
}

// ---------- layout: keep things apart ----------
const hits = (a, b) => a[0] < b[0] + b[2] + GAP && b[0] < a[0] + a[2] + GAP && a[1] < b[1] + b[3] + GAP && b[1] < a[1] + a[3] + GAP;
const clampX = (x, w) => Math.max(MARGIN, Math.min(window.innerWidth - w - MARGIN, x));
const clampY = (y, h) => Math.max(MARGIN, Math.min(window.innerHeight - h - MARGIN, y));

// The bar and the reply bubble under it own the top centre of the screen.
function reserved() {
  const r = [[window.innerWidth / 2 - 190, 0, 380, 52]];
  for (const c of document.querySelectorAll('.card, .wr.pin')) { const b = c.getBoundingClientRect(); if (b.width) r.push([b.left, b.top, b.width, b.height]); }
  return r;
}

// Find the nearest free spot for a w-by-h block that wants to be at (x, y).
function fit(x, y, w, h) {
  let best = [clampX(x, w), clampY(y, h)];
  const free = (p) => !taken.some((t) => hits([p[0], p[1], w, h], t));
  if (!free(best)) {
    const tries = [];
    for (const t of taken) {
      tries.push([best[0], t[1] + t[3] + GAP], [best[0], t[1] - h - GAP], [t[0] + t[2] + GAP, best[1]], [t[0] - w - GAP, best[1]]);
    }
    const ok = tries.map((p) => [clampX(p[0], w), clampY(p[1], h)]).filter(free)
      .sort((a, b) => Math.hypot(a[0] - x, a[1] - y) - Math.hypot(b[0] - x, b[1] - y));
    if (ok.length) best = ok[0];
  }
  taken.push([best[0], best[1], w, h]);
  return best;
}

// ---------- strokes ----------
// Every stroke is drawn twice: a dark underlay for contrast on any background, then the colour.
// It traces itself from start to end, taking longer the longer it is.
function stroke(group, tag, attrs, color, width = 4) {
  const under = el(tag, { ...attrs, class: 'shape under drawn', 'stroke-width': width + 4 }, group);
  const top = el(tag, { ...attrs, class: 'shape drawn', stroke: color, 'stroke-width': width }, group);
  const len = top.getTotalLength ? Math.ceil(top.getTotalLength()) : 600;
  const dur = Math.max(280, Math.min(1100, len * 0.9));
  for (const n of [under, top]) {
    n.style.setProperty('--len', len);
    n.style.animationDuration = `${dur}ms`;
    n.style.animationDelay = `${T}ms`;
  }
  T += dur * 0.85;
  return top;
}

// ---------- notes ----------
// A small label: its pill fades in, then the words are written out a letter at a time.
function note(group, x, y, text, color) {
  const g = el('g', {}, group);
  const lines = String(text).split('\n').flatMap((l) => wrap(l, 44));
  const t = el('text', { class: 'note', x: 0, y: 0, fill: '#fff' }, g);
  const chars = [];
  lines.forEach((line, i) => {
    const row = el('tspan', { x: 0, dy: i === 0 ? 0 : 21 }, t);
    for (const ch of line) { const c = el('tspan', { class: 'ch' }, row); c.textContent = ch; chars.push(c); }
  });
  const b = t.getBBox();
  const padX = 12, padY = 9, w = b.width + padX * 2, h = b.height + padY * 2;
  const [nx, ny] = fit(x, y, w, h);
  const bg = el('rect', { class: 'pill', x: nx, y: ny, width: w, height: h, rx: 10, fill: 'rgba(20,18,17,.93)', stroke: color, 'stroke-width': 1.5 });
  bg.style.animationDelay = `${T}ms`;
  g.insertBefore(bg, t);
  t.setAttribute('transform', `translate(${nx + padX - b.x}, ${ny + padY - b.y})`);
  const step = 1000 / CPS;
  chars.forEach((c, i) => { c.style.animationDelay = `${T + 140 + i * step}ms`; });
  T += 160 + chars.length * step;
}

function wrap(line, max) {
  const out = []; let cur = '';
  for (const word of line.split(/\s+/)) {
    if ((cur + ' ' + word).trim().length > max && cur) { out.push(cur); cur = word; } else cur = (cur + ' ' + word).trim();
  }
  out.push(cur);
  return out;
}

// ---------- shapes ----------
// Two looks. "hand" is the default: lines bow slightly, circles overshoot, labels are handwritten,
// the way someone would mark up a page. "clean" is exact geometry with boxed labels.
let STYLE = 'hand';
let STACKS = {};
const HAND_FONT = '"Ink Free", "Segoe Print", "Comic Sans MS", cursive';
const writes = document.getElementById('writes');

// Small repeatable randomness, so the same shape always wobbles the same way.
function rng(seed) { let s = (seed | 0) || 1; return () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const seedOf = (...n) => n.reduce((acc, v) => (acc * 31 + Math.round(v)) | 0, 7);
const f1 = (n) => n.toFixed(1);

// A smooth curve through points (Catmull-Rom, written as cubic Béziers).
function smooth(pts, closed = false) {
  if (pts.length < 3) return 'M' + pts.map((p) => f1(p[0]) + ' ' + f1(p[1])).join(' L') + (closed ? ' Z' : '');
  const P = closed ? [pts[pts.length - 1], ...pts, pts[0], pts[1]] : [pts[0], ...pts, pts[pts.length - 1]];
  let d = 'M' + f1(P[1][0]) + ' ' + f1(P[1][1]);
  for (let i = 1; i < P.length - 2; i++) {
    const p0 = P[i - 1], p1 = P[i], p2 = P[i + 1], p3 = P[i + 2];
    d += ' C' + f1(p1[0] + (p2[0] - p0[0]) / 6) + ' ' + f1(p1[1] + (p2[1] - p0[1]) / 6) + ' '
      + f1(p2[0] - (p3[0] - p1[0]) / 6) + ' ' + f1(p2[1] - (p3[1] - p1[1]) / 6) + ' ' + f1(p2[0]) + ' ' + f1(p2[1]);
  }
  return d + (closed ? ' Z' : '');
}

// A straight line as a hand would draw it: a slight bow, ends not quite exact.
function handLine(x0, y0, x1, y1) {
  const r = rng(seedOf(x0, y0, x1, y1));
  const len = Math.hypot(x1 - x0, y1 - y0) || 1;
  const nx = -(y1 - y0) / len, ny = (x1 - x0) / len;
  const bow = (r() - 0.5) * Math.min(20, len * 0.07);
  const j = () => (r() - 0.5) * 3;
  return 'M' + f1(x0 + j()) + ' ' + f1(y0 + j()) + ' Q' + f1((x0 + x1) / 2 + nx * bow) + ' ' + f1((y0 + y1) / 2 + ny * bow) + ' ' + f1(x1 + j()) + ' ' + f1(y1 + j());
}

// A circle drawn in one go: starts near the top, wobbles a little, and overshoots where it closes.
function handEllipse(cx, cy, rx, ry) {
  const r = rng(seedOf(cx, cy, rx, ry));
  const start = -2.0 + (r() - 0.5) * 0.6, sweep = Math.PI * 2 + 0.5, ph = r() * 6.28, n = 28;
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, ang = start + sweep * t;
    const k = 1 + 0.035 * Math.sin(2 * ang + ph) + (r() - 0.5) * 0.025 + 0.07 * Math.max(0, t - 0.85) / 0.15;
    pts.push([cx + Math.cos(ang) * rx * k, cy + Math.sin(ang) * ry * k]);
  }
  return smooth(pts);
}

function handBox(x, y, w, h) {
  const r = rng(seedOf(x, y, w, h));
  const j = (m = 4) => (r() - 0.5) * m;
  const c = [[x + j(), y + j()], [x + w + j(), y + j()], [x + w + j(), y + h + j()], [x + j(), y + h + j()], [x + j(), y - 6 + j()]];
  let d = 'M' + f1(c[0][0]) + ' ' + f1(c[0][1]);
  for (let i = 1; i < c.length; i++) {
    const p = c[i - 1], q = c[i], len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    const bow = (r() - 0.5) * Math.min(14, len * 0.04);
    d += ' Q' + f1((p[0] + q[0]) / 2 - (q[1] - p[1]) / len * bow) + ' ' + f1((p[1] + q[1]) / 2 + (q[0] - p[0]) / len * bow) + ' ' + f1(q[0]) + ' ' + f1(q[1]);
  }
  return d;
}

const fillOf = (c) => (!c || c === 'none' ? null : safeColor(c));
function fillIn(group, tag, attrs, color, before) {
  const n = el(tag, { ...attrs, class: 'fillin', fill: color, stroke: 'none' });
  n.style.animationDelay = T + 'ms';
  group.insertBefore(n, before || null);
  return n;
}

// Free writing: plain words anywhere on the screen, any size, typed out as you read.
function drawWriting(s) {
  const text = String(s.text || s.label || '');
  if (!text.trim()) return;
  const d = document.createElement('div');
  d.className = 'wr' + (s.bullet ? ' bullet' : '') + (s.pin ? ' pin' : '');
  const size = typeof s.size === 'number' ? Math.max(10, Math.min(200, s.size)) : ({ small: 15, medium: 21, large: 32, huge: 52 })[s.size] || 21;
  d.style.fontSize = size + 'px';
  const hand = s.font ? s.font === 'handwriting' : (s.style || STYLE) === 'hand';
  if (s.font && STACKS[s.font]) d.style.fontFamily = STACKS[s.font];
  else if (hand) d.style.fontFamily = HAND_FONT;
  if (hand) d.classList.add('hand');
  if (s.color) { d.style.color = safeColor(s.color); d.style.setProperty('--c', safeColor(s.color)); }
  if (s.maxWidth) d.style.maxWidth = Math.max(80, s.maxWidth) + 'px';
  const span = document.createElement('span');
  span.textContent = text;
  d.appendChild(span);
  writes.appendChild(d);
  const r = d.getBoundingClientRect();
  const want = s.at || [window.innerWidth / 2 - r.width / 2, window.innerHeight * 0.3];
  const [x, y] = fit(want[0], want[1], r.width, r.height);
  d.style.left = x + 'px'; d.style.top = y + 'px';
  d.style.width = Math.ceil(r.width) + 1 + 'px'; d.style.minHeight = r.height + 'px'; // hold the layout while it is written
  if (s.rotate) d.style.rotate = Math.max(-45, Math.min(45, Number(s.rotate) || 0)) + 'deg';
  span.textContent = '';
  let i = 0;
  setTimeout(() => {
    const iv = setInterval(() => {
      if (!d.isConnected) return clearInterval(iv);
      i = Math.min(text.length, i + Math.max(1, Math.round(CPS * 30 / 1000)));
      span.textContent = text.slice(0, i);
      if (i >= text.length) clearInterval(iv);
    }, 30);
  }, T);
  T += text.length * 1000 / CPS + 150;
}

// A label for a mark: handwritten beside it in the hand look, a small pill in the clean look.
function labelFor(group, x, y, text, color, hand) {
  if (hand) drawWriting({ text, at: [x, y], size: 22, color, style: 'hand' });
  else note(group, x, y, text, color);
}

function drawShape(s) {
  const color = safeColor(s.color);
  const hand = (s.style || STYLE) === 'hand';
  const W = Math.max(1.5, Math.min(28, Number(s.width) || 4));
  const fill = fillOf(s.fill);
  if (s.type === 'writing' || s.type === 'text') {
    if (s.type === 'text' && !hand && s.at) { note(el('g', {}, layer), s.at[0], s.at[1], s.text || s.label || '', color); return; }
    return drawWriting(s);
  }
  const g = el('g', {}, layer);
  let anchor = null; // where a label should sit
  switch (s.type) {
    case 'circle': {
      if (!s.center) break;
      const r = Math.max(10, s.radius || 28);
      const [cx, cy] = s.center;
      const d = hand ? handEllipse(cx, cy, r, r * 0.94) : 'M' + cx + ' ' + (cy - r) + ' A' + r + ' ' + r + ' 0 1 1 ' + (cx - 0.01) + ' ' + (cy - r);
      const top = stroke(g, 'path', { d }, color, W);
      if (fill) fillIn(g, 'circle', { cx, cy, r }, fill, g.firstChild);
      taken.push([cx - r, cy - r, r * 2, r * 2]);
      anchor = [cx + r + GAP, cy - 18];
      break;
    }
    case 'box': case 'highlight': {
      if (!s.region) break;
      const [x0, y0, x1, y1] = s.region;
      const x = Math.min(x0, x1), y = Math.min(y0, y1), w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
      if (s.type === 'highlight') {
        const r = el('rect', { x, y, width: w, height: h, rx: 6, fill: color, 'fill-opacity': .28, class: 'wipe' }, g);
        r.style.animationDelay = T + 'ms';
        T += 320;
      } else {
        if (hand) stroke(g, 'path', { d: handBox(x - 5, y - 5, w + 10, h + 10) }, color, W);
        else stroke(g, 'rect', { x: x - 4, y: y - 4, width: w + 8, height: h + 8, rx: 8 }, color, W);
        if (fill) fillIn(g, 'rect', { x, y, width: w, height: h, rx: 6 }, fill, g.firstChild);
      }
      if (w * h < 60000) taken.push([x - 4, y - 4, w + 8, h + 8]); // small targets must stay uncovered
      anchor = [x, y + h + GAP + 4];
      break;
    }
    case 'arrow': case 'line': {
      if (!s.from || !s.to) break;
      const [x0, y0] = s.from, [x1, y1] = s.to;
      stroke(g, 'path', { d: hand ? handLine(x0, y0, x1, y1) : 'M' + x0 + ' ' + y0 + ' L' + x1 + ' ' + y1 }, color, W);
      if (s.type === 'arrow') {
        const ang = Math.atan2(y1 - y0, x1 - x0), L = 14 + W * 1.5, spread = 0.45;
        const px = (da) => x1 - L * Math.cos(ang + da), py = (da) => y1 - L * Math.sin(ang + da);
        if (hand) { stroke(g, 'path', { d: handLine(px(spread), py(spread), x1, y1) }, color, W); stroke(g, 'path', { d: handLine(x1, y1, px(-spread), py(-spread)) }, color, W); }
        else stroke(g, 'path', { d: 'M' + px(spread) + ' ' + py(spread) + ' L' + x1 + ' ' + y1 + ' L' + px(-spread) + ' ' + py(-spread) }, color, W);
      }
      taken.push([x1 - 14, y1 - 14, 28, 28]); // keep the thing being pointed at clear
      anchor = [x0 - 20, y0 + (y0 > y1 ? GAP : -48)];
      break;
    }
    // A stroke through points: straight segments, or a flowing curve with smooth: true.
    case 'path': case 'curve': {
      if (!s.points || s.points.length < 2) break;
      const curved = s.type === 'curve' || s.smooth || hand;
      const d = curved ? smooth(s.points, !!s.closed) : 'M' + s.points.map((p) => p[0] + ' ' + p[1]).join(' L') + (s.closed ? ' Z' : '');
      stroke(g, 'path', { d }, color, W);
      if (fill) fillIn(g, 'path', { d }, fill, g.firstChild);
      anchor = [s.points[0][0], s.points[0][1] - 48];
      break;
    }
    // A picture: any SVG path data, drawn in its own small coordinate box and placed in a region.
    case 'svg': {
      if (!s.region) break;
      const [x0, y0, x1, y1] = s.region;
      const x = Math.min(x0, x1), y = Math.min(y0, y1), w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
      const bw = Math.max(1, (s.box && s.box[0]) || 100), bh = Math.max(1, (s.box && s.box[1]) || 100);
      const sc = Math.min(w / bw, h / bh) || 1;
      const gg = el('g', { transform: 'translate(' + f1(x + (w - bw * sc) / 2) + ' ' + f1(y + (h - bh * sc) / 2) + ') scale(' + sc.toFixed(4) + ')' }, g);
      const list = Array.isArray(s.paths) && s.paths.length ? s.paths : [{ d: s.d }];
      for (const p of list.slice(0, 80)) {
        const d = String((p && p.d) || '');
        if (!d || d.length > 6000 || !/^[MmLlHhVvCcSsQqTtAaZz0-9eE\s,.+\-]+$/.test(d)) continue; // path data only
        const col = safeColor(p.color || s.color), pw = Math.max(1, Math.min(28, Number(p.width || s.width) || 3)) / sc;
        const pf = fillOf(p.fill);
        const under = el('path', { d, class: 'shape under ink', pathLength: 1, 'stroke-width': pw + 3 / sc }, gg);
        const top = el('path', { d, class: 'shape ink', stroke: col, pathLength: 1, 'stroke-width': pw }, gg);
        let len = 300; try { len = top.getTotalLength() * sc; } catch {}
        const dur = Math.max(260, Math.min(1500, len * 1.1));
        for (const n of [under, top]) { n.style.animationDuration = dur + 'ms'; n.style.animationDelay = T + 'ms'; }
        T += dur * 0.8;
        if (pf) fillIn(gg, 'path', { d }, pf, under);
      }
      anchor = [x, y + h + GAP];
      break;
    }
  }
  if (s.label && anchor) labelFor(g, anchor[0], anchor[1], s.label, color, hand);
}

// ---------- cards ----------
// A titled block of rows, for a schedule, list or plan. The frame settles in, the accent line is
// ruled across the top, then the title and each row are written in turn. Built with textContent only.
function drawCard(s) {
  const id = String(s.id || s.title || 'card').toLowerCase();
  for (const old of [...document.querySelectorAll('.card')]) if (old.dataset.id === id) old.remove();
  const card = document.createElement('div');
  card.className = 'card';
  card.dataset.id = id;
  if (s.color) card.style.setProperty('--c', safeColor(s.color));
  card.style.setProperty('--d', `${T}ms`);
  let at = T + 260; // when the next line of writing starts
  const add = (tag, cls, text, parent = card) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; parent.appendChild(n); return n; };
  const written = (n, len) => { const dur = Math.max(260, len * 1000 / CPS); n.classList.add('write'); n.style.setProperty('--d', `${at}ms`); n.style.setProperty('--dur', `${dur}ms`); at += dur + 60; };

  // The card can be grabbed anywhere and dragged, minimised to its title, or closed.
  let dragging = null;
  card.addEventListener('mouseenter', () => window.halo.send('overlay-hit', true));
  card.addEventListener('mouseleave', () => { if (!dragging) window.halo.send('overlay-hit', false); });
  card.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    const r = card.getBoundingClientRect();
    // Lift it out of the stack so it can go anywhere.
    if (!card.classList.contains('placed')) { card.classList.add('placed'); card.style.left = `${r.left}px`; card.style.top = `${r.top}px`; document.body.appendChild(card); }
    card.style.animation = 'none'; card.style.opacity = 1;
    dragging = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    card.classList.add('dragging');
    card.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  card.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const r = card.getBoundingClientRect();
    card.style.left = `${Math.max(4, Math.min(window.innerWidth - r.width - 4, e.clientX - dragging.dx))}px`;
    card.style.top = `${Math.max(4, Math.min(window.innerHeight - 40, e.clientY - dragging.dy))}px`;
  });
  const drop = (e) => {
    if (!dragging) return;
    dragging = null; card.classList.remove('dragging'); taken = reserved();
    try { card.releasePointerCapture(e.pointerId); } catch {}
    if (!card.matches(':hover')) window.halo.send('overlay-hit', false);
  };
  card.addEventListener('pointerup', drop);
  card.addEventListener('pointercancel', drop);
  const tools = add('div', 'tools');
  const mini = add('button', 'mini', '–', tools);
  mini.title = 'Minimise'; mini.setAttribute('aria-label', 'Minimise this card');
  mini.addEventListener('click', () => { const on = card.classList.toggle('min'); mini.textContent = on ? '+' : '–'; mini.title = on ? 'Expand' : 'Minimise'; setTimeout(() => { taken = reserved(); }, 320); });
  const x = add('button', 'close', '×', tools);
  x.title = 'Close';
  x.setAttribute('aria-label', 'Close this card');
  x.addEventListener('click', () => {
    card.classList.add('closing');
    setTimeout(() => { card.remove(); taken = reserved(); window.halo.send('card-closed', document.querySelectorAll('.card').length); }, 180);
  });
  const title = s.title || 'Note';
  written(add('h2', '', title), title.length);
  const bodyEl = add('div', 'body');
  const inner = add('div', 'inner', null, bodyEl);
  for (const raw of s.lines || []) {
    const line = String(raw).trim();
    if (!line) continue;
    if (line.startsWith('# ')) { written(add('h3', '', line.slice(2), inner), line.length); continue; }
    const row = add('div', 'row', null, inner);
    const check = line.match(/^\[( |x|X)\]\s*(.*)$/);
    const cut = line.indexOf(' | ');
    if (check) { add('span', 'box' + (check[1] === ' ' ? '' : ' done'), null, row); add('span', check[1] === ' ' ? '' : 'done-text', check[2], row); }
    else if (cut > 0) { add('span', 'key', line.slice(0, cut), row); add('span', '', line.slice(cut + 3), row); }
    else add('span', '', line.replace(/^[-*•]\s+/, ''), row);
    written(row, line.length);
  }

  if (s.at) {
    card.classList.add('placed');
    document.body.appendChild(card);
    const r = card.getBoundingClientRect();
    const [x, y] = fit(s.at[0], s.at[1], r.width, r.height);
    card.style.left = `${x}px`;
    card.style.top = `${y}px`;
  } else {
    cardsEl.appendChild(card); // the column at the top right stacks cards with an even gap
    const r = card.getBoundingClientRect();
    taken.push([r.left, r.top, r.width, r.height]);
  }
  T += 320;
}
function clearCards() { for (const c of [...document.querySelectorAll('.card, .wr')]) c.remove(); }

function clear(keepCards = false) {
  clearTimeout(fadeTimer);
  layer.replaceChildren();
  for (const w of [...document.querySelectorAll('.wr:not(.pin)')]) w.remove();
  if (!keepCards) clearCards();
  taken = reserved();
}

function draw({ shapes = [], replace = true, duration = 0 }) {
  if (replace) clear(true); // replacing marks never takes down a card; a card is replaced by one with the same id
  else if (!taken.length) taken = reserved();
  T = 0;
  // Cards first, so notes and labels are placed around them rather than under them.
  const ordered = [...shapes.filter((s) => s.type === 'card'), ...shapes.filter((s) => s.type !== 'card')];
  for (const s of ordered) { try { if (s.type === 'card') drawCard(s); else drawShape(s); } catch (e) { console.error(e); } }
  if (duration > 0) {
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => {
      for (const g of [...layer.children, ...document.querySelectorAll('.wr:not(.pin)')]) g.classList.add('fade');
      fadeTimer = setTimeout(() => clear(true), 520);
    }, duration * 1000 + T);
  }
}

function ripple([x, y]) {
  const c = el('circle', { cx: x, cy: y, r: 16, class: 'ripple' }, fx);
  setTimeout(() => c.remove(), 600);
}

// ---------- Claude's words, written on the screen under the bar ----------
// Replies are written out at reading pace, so you read along as the words arrive.
const sayEl = document.getElementById('say');
let CPS = 34;                 // characters per second for everything that is written out
let sayTimer = null, typeTimer = null, streaming = false;
let sayFull = '', sayShown = 0, hideWhenDone = false;
let talking = false;          // the user is speaking: replies stay hidden and wait
let replySeconds = null;       // null = long enough to read; 0 = stay until the next request; else seconds
const lingerMs = () => (replySeconds === 0 ? Infinity : replySeconds > 0 ? replySeconds * 1000 : Math.max(6000, sayFull.length * 60));

function hideSay() {
  clearTimeout(sayTimer); clearInterval(typeTimer); typeTimer = null;
  streaming = false; hideWhenDone = false;
  sayEl.classList.remove('shown');
  sayTimer = setTimeout(() => { sayEl.classList.remove('on'); sayEl.replaceChildren(); sayFull = ''; sayShown = 0; }, 260);
}

// One bullet per message, written out as it arrives.
function renderSay() {
  const shown = sayFull.slice(0, sayShown);
  const parts = shown.trim() ? [shown] : []; // one bullet for the whole message
  while (sayEl.children.length > parts.length) sayEl.lastChild.remove();
  parts.forEach((p, i) => {
    let line = sayEl.children[i];
    if (!line) { line = document.createElement('div'); line.className = 'line'; line.appendChild(document.createElement('span')); sayEl.appendChild(line); }
    if (line.firstChild.textContent !== p) line.firstChild.textContent = p;
  });
}
const sayText = () => sayFull.slice(0, sayShown);

function typeOn() {
  if (typeTimer) return;
  const tick = 30;
  typeTimer = setInterval(() => {
    if (talking) return; // hold the reply until they have finished speaking
    if (sayShown < sayFull.length) {
      sayShown = Math.min(sayFull.length, sayShown + Math.max(1, Math.round(CPS * tick / 1000)));
      // Finish the word rather than stopping mid-letter-pair on a space.
      renderSay();
      return;
    }
    if (streaming) return; // more words may still be coming
    clearInterval(typeTimer); typeTimer = null;
    if (hideWhenDone) { hideWhenDone = false; clearTimeout(sayTimer); if (isFinite(lingerMs())) sayTimer = setTimeout(hideSay, lingerMs()); }
  }, tick);
}

function say({ text = '', kind = 'reply', append = false, hold = true }) {
  clearTimeout(sayTimer);
  if (append && streaming) sayFull += text;
  else if (!append && sayFull && text.startsWith(sayText()) && sayEl.classList.contains('shown')) sayFull = text; // the finished reply: keep writing where we are
  else { sayFull = text; sayShown = 0; sayEl.replaceChildren(); }
  streaming = append;
  if (!sayFull.trim()) return;
  sayEl.className = `on ${kind === 'reply' ? '' : kind}`;
  requestAnimationFrame(() => sayEl.classList.add('shown'));
  // Stay long enough to read after the last word is written, then get out of the way.
  hideWhenDone = !append && !hold;
  typeOn();
}

function releaseSay() {
  streaming = false;
  clearTimeout(sayTimer);
  if (!sayFull.trim()) return;
  hideWhenDone = true;
  typeOn();
}

window.halo.onOverlay((m) => {
  if (m.op === 'place') {
    const talk = document.getElementById('talk');
    talk.className = !m.at && m.where && m.where !== 'top' && m.where !== 'auto' ? `p-${m.where}` : '';
    sayEl.classList.toggle('backed', !!m.backed);
    talk.style.cssText = '';
    if (m.at) { // an exact spot: the reply's top-left corner goes there, kept on screen
      const w = Math.max(260, Math.min(m.width || 560, window.innerWidth * 0.46));
      const [fx, fy] = fit(m.at[0], Math.min(window.innerHeight - 160, m.at[1]), w, 140); // keep clear of cards
      talk.style.cssText = `left:${fx}px; top:${fy}px; transform:none; width:${w}px; align-items:flex-start;`;
    }
    sayEl.style.fontSize = ({ small: '15px', medium: '', large: '28px', huge: '44px' })[m.size] || '';
    sayEl.style.fontFamily = m.font || '';
    replySeconds = m.seconds === 0 || m.seconds > 0 ? m.seconds : null;
    return;
  }
  if (m.op === 'talking') { talking = !!m.on; document.body.classList.toggle('talking', talking); return; }
  if (m.op === 'cursor') {
    const ptr = document.getElementById('ptr');
    if (!m.at) return ptr.classList.remove('on');
    if (m.name) document.getElementById('ptrName').textContent = m.name;
    ptr.style.transform = `translate(${m.at[0] - 6}px, ${m.at[1] - 4}px)`; // the arrow's tip sits on the real pointer position
    return ptr.classList.add('on');
  }
  if (m.op === 'font') { if (m.cps) CPS = Math.max(8, Math.min(200, m.cps)); if (m.stacks) STACKS = m.stacks; if (m.drawStyle) STYLE = m.drawStyle === 'clean' ? 'clean' : 'hand'; return document.documentElement.style.setProperty('--font', m.family); }
  if (m.op === 'say') return say(m);
  if (m.op === 'unsay') return hideSay();
  if (m.op === 'release') return releaseSay();
  if (m.op === 'draw') draw(m);
  else if (m.op === 'clear') clear(!!m.keepCards);
  else if (m.op === 'ripple') ripple(m.at);
  else if (m.op === 'glow') glow.classList.toggle('on', !!m.on);
  else if (m.op === 'status') { chip.textContent = m.text || ''; chip.classList.toggle('on', !!m.text); }
});
