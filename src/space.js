// Finds the emptiest parts of the screen, so writing and drawings can go where there is room
// instead of on top of what the user is looking at.
//
// The screenshot is shrunk to a coarse grid. A cell is "busy" if it differs from its neighbours
// (text, icons, edges, pictures) and "open" if it is flat (desktop background, blank page, margins).
// The largest all-open rectangles are returned, biggest first.
const GW = 96, GH = 54;

function freeAreas(image, { count = 3, minW = 0, minH = 0 } = {}) {
  const full = image.getSize();
  const small = image.resize({ width: GW, height: GH, quality: 'good' });
  const bmp = small.toBitmap(); // BGRA
  const { width: w, height: h } = small.getSize();
  const lum = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) lum[i] = 0.114 * bmp[i * 4] + 0.587 * bmp[i * 4 + 1] + 0.299 * bmp[i * 4 + 2];

  const busy = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = lum[y * w + x];
    const dx = x + 1 < w ? Math.abs(v - lum[y * w + x + 1]) : 0;
    const dy = y + 1 < h ? Math.abs(v - lum[(y + 1) * w + x]) : 0;
    if (Math.max(dx, dy) > 9) busy[y * w + x] = 1;
  }
  // Keep a one-cell margin around anything busy.
  const grid = new Uint8Array(busy);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!busy[y * w + x]) continue;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const xx = x + i, yy = y + j;
      if (xx >= 0 && yy >= 0 && xx < w && yy < h) grid[yy * w + xx] = 1;
    }
  }
  // The bar lives at the top centre; never offer that strip.
  for (let y = 0; y < 3; y++) for (let x = Math.floor(w * 0.38); x < Math.ceil(w * 0.62); x++) grid[y * w + x] = 1;

  const sx = full.width / w, sy = full.height / h;
  const out = [];
  for (let n = 0; n < count; n++) {
    const best = largestRect(grid, w, h);
    if (!best || best.w < 4 || best.h < 3) break;
    const r = { x0: Math.round(best.x * sx), y0: Math.round(best.y * sy), x1: Math.round((best.x + best.w) * sx), y1: Math.round((best.y + best.h) * sy) };
    if (r.x1 - r.x0 >= minW && r.y1 - r.y0 >= minH) out.push(r);
    for (let y = best.y; y < best.y + best.h; y++) for (let x = best.x; x < best.x + best.w; x++) grid[y * w + x] = 1;
  }
  return out;
}

// Largest rectangle of zeros in a 0/1 grid (row-by-row histogram method).
function largestRect(grid, w, h) {
  const heights = new Int32Array(w);
  let best = null;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) heights[x] = grid[y * w + x] ? 0 : heights[x] + 1;
    const stack = [];
    for (let x = 0; x <= w; x++) {
      const cur = x < w ? heights[x] : 0;
      let start = x;
      while (stack.length && stack[stack.length - 1][1] >= cur) {
        const [sx, sh] = stack.pop();
        const area = sh * (x - sx);
        // Prefer areas that are wide enough to write in over tall slivers.
        const score = area * Math.min(1, (x - sx) / (sh * 1.2 || 1));
        if (sh > 0 && (!best || score > best.score)) best = { x: sx, y: y - sh + 1, w: x - sx, h: sh, score };
        start = sx;
      }
      stack.push([start, cur]);
    }
  }
  return best;
}

module.exports = { freeAreas };
