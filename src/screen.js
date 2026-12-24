// Screen capture and the three coordinate spaces:
//   shot  = pixels of the downscaled screenshot Claude sees (what Claude speaks in)
//   phys  = physical pixels on the Windows virtual desktop (what SendInput wants)
//   dip   = Electron device-independent pixels inside the overlay window
const { screen, desktopCapturer } = require('electron');
const config = require('./config');

let hooks = { before: async () => {}, after: async () => {} };
function setCaptureHooks(h) { hooks = { ...hooks, ...h }; }
function getCaptureHooks() { return hooks; }

function display() {
  const id = config.load().displayId;
  const all = screen.getAllDisplays();
  return all.find((d) => d.id === id) || screen.getPrimaryDisplay();
}

function geometry() {
  const d = display();
  const physW = Math.round(d.size.width * d.scaleFactor);
  const physH = Math.round(d.size.height * d.scaleFactor);
  const origin = screen.dipToScreenPoint({ x: d.bounds.x, y: d.bounds.y });
  const scale = Math.min(1, config.load().shotLongEdge / Math.max(physW, physH));
  return {
    display: d, physW, physH, physX: origin.x, physY: origin.y, scale,
    shotW: Math.round(physW * scale), shotH: Math.round(physH * scale),
    dipW: d.bounds.width, dipH: d.bounds.height,
  };
}

const shotToPhys = ([x, y]) => {
  const g = geometry();
  return [g.physX + (x + 0.5) / g.scale, g.physY + (y + 0.5) / g.scale];
};
const physToShot = ({ x, y }) => {
  const g = geometry();
  return [Math.round((x - g.physX) * g.scale), Math.round((y - g.physY) * g.scale)];
};
const shotToDip = ([x, y]) => {
  const g = geometry();
  return [(x * g.dipW) / g.shotW, (y * g.dipH) / g.shotH];
};
const shotLenToDip = (n) => { const g = geometry(); return (n * g.dipW) / g.shotW; };

function inBounds([x, y]) {
  const g = geometry();
  return x >= 0 && y >= 0 && x < g.shotW && y < g.shotH;
}

async function grab(width, height) {
  const g = geometry();
  await hooks.before();
  try {
    const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width, height } });
    const src = sources.find((s) => s.display_id === String(g.display.id)) || sources[0];
    if (!src || src.thumbnail.isEmpty()) throw new Error('Screen capture returned nothing');
    return src.thumbnail;
  } finally {
    await hooks.after();
  }
}

const asBlock = (img, quality = 82) => ({
  type: 'image',
  source: { type: 'base64', media_type: 'image/jpeg', data: img.toJPEG(quality).toString('base64') },
});

// Full-display screenshot at the size Claude works in.
async function screenshot() {
  const g = geometry();
  let img = await grab(g.shotW, g.shotH);
  const s = img.getSize();
  if (s.width !== g.shotW || s.height !== g.shotH) img = img.resize({ width: g.shotW, height: g.shotH, quality: 'best' });
  return { image: img, block: asBlock(img), width: g.shotW, height: g.shotH };
}

// A region of the display at full resolution, for reading small text.
async function zoom([x0, y0, x1, y1]) {
  const g = geometry();
  const full = await grab(g.physW, g.physH);
  const fs = full.getSize();
  const k = fs.width / g.shotW;
  const rect = {
    x: Math.max(0, Math.round(Math.min(x0, x1) * k)),
    y: Math.max(0, Math.round(Math.min(y0, y1) * k)),
    width: Math.max(8, Math.round(Math.abs(x1 - x0) * k)),
    height: Math.max(8, Math.round(Math.abs(y1 - y0) * k)),
  };
  rect.width = Math.min(rect.width, fs.width - rect.x);
  rect.height = Math.min(rect.height, fs.height - rect.y);
  let img = full.crop(rect);
  const long = Math.max(rect.width, rect.height);
  if (long > g.shotW) {
    const f = g.shotW / long;
    img = img.resize({ width: Math.round(rect.width * f), height: Math.round(rect.height * f), quality: 'best' });
  }
  return { image: img, block: asBlock(img, 90) };
}

module.exports = {
  display, geometry, screenshot, zoom, setCaptureHooks, getCaptureHooks,
  shotToPhys, physToShot, shotToDip, shotLenToDip, inBounds,
};
