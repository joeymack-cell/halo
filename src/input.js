// Windows mouse and keyboard control through user32 SendInput.
// All coordinates here are physical pixels on the virtual desktop.
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');

const MOUSEINPUT = koffi.struct('MOUSEINPUT', {
  dx: 'int32', dy: 'int32', mouseData: 'uint32', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
});
const KEYBDINPUT = koffi.struct('KEYBDINPUT', {
  wVk: 'uint16', wScan: 'uint16', dwFlags: 'uint32', time: 'uint32', dwExtraInfo: 'uintptr_t',
});
const INPUT_U = koffi.union('INPUT_U', { mi: MOUSEINPUT, ki: KEYBDINPUT });
const INPUT = koffi.struct('INPUT', { type: 'uint32', u: INPUT_U });
const POINT = koffi.struct('POINT', { x: 'int32', y: 'int32' });

const SendInput = user32.func('uint32 __stdcall SendInput(uint32 cInputs, INPUT *pInputs, int cbSize)');
const GetCursorPos = user32.func('bool __stdcall GetCursorPos(_Out_ POINT *p)');
const GetSystemMetrics = user32.func('int __stdcall GetSystemMetrics(int i)');
const VkKeyScanW = user32.func('int16 __stdcall VkKeyScanW(uint16 ch)');
const MapVirtualKeyW = user32.func('uint32 __stdcall MapVirtualKeyW(uint32 code, uint32 mapType)');
const GetForegroundWindow = user32.func('void * __stdcall GetForegroundWindow()');
const SetForegroundWindow = user32.func('bool __stdcall SetForegroundWindow(void *hwnd)');

const INPUT_SIZE = koffi.sizeof(INPUT);
const M = { MOVE: 0x1, LDOWN: 0x2, LUP: 0x4, RDOWN: 0x8, RUP: 0x10, MDOWN: 0x20, MUP: 0x40, WHEEL: 0x800, HWHEEL: 0x1000, VDESK: 0x4000, ABS: 0x8000 };
const K = { EXT: 0x1, UP: 0x2, UNICODE: 0x4 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Takeover tracking: where the agent last left the cursor, and whether it is mid-move.
const state = { lastPos: null, busy: false, acted: false };

function send(inputs) {
  const n = SendInput(inputs.length, inputs, INPUT_SIZE);
  if (n !== inputs.length) throw new Error(`SendInput delivered ${n} of ${inputs.length} events (is an administrator window in front?)`);
}
const mouseEv = (flags, data = 0, dx = 0, dy = 0) => ({ type: 0, u: { mi: { dx, dy, mouseData: data >>> 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } } });
const keyEv = (vk, scan, flags) => ({ type: 1, u: { ki: { wVk: vk, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: 0 } } });

function cursor() {
  const p = {};
  GetCursorPos(p);
  return { x: p.x, y: p.y };
}

function moveRaw(x, y) {
  const vx = GetSystemMetrics(76), vy = GetSystemMetrics(77), vw = GetSystemMetrics(78), vh = GetSystemMetrics(79);
  const nx = Math.round(((x - vx) * 65535) / Math.max(1, vw - 1));
  const ny = Math.round(((y - vy) * 65535) / Math.max(1, vh - 1));
  send([mouseEv(M.MOVE | M.ABS | M.VDESK, 0, nx, ny)]);
}

async function move(x, y, { glide = true } = {}) {
  x = Math.round(x); y = Math.round(y);
  state.busy = true;
  try {
    if (glide) {
      const from = cursor();
      const steps = 8;
      for (let i = 1; i < steps; i++) {
        const t = i / steps, e = t * t * (3 - 2 * t);
        moveRaw(from.x + (x - from.x) * e, from.y + (y - from.y) * e);
        await sleep(9);
      }
    }
    moveRaw(x, y);
    await sleep(20);
    state.lastPos = cursor();
    state.acted = true;
  } finally {
    state.busy = false;
  }
}

const BTN = { left: [M.LDOWN, M.LUP], right: [M.RDOWN, M.RUP], middle: [M.MDOWN, M.MUP] };

async function withModifiers(mods, fn) {
  const keys = (mods || []).map((m) => resolveKey(m));
  for (const k of keys) keyDown(k);
  if (keys.length) await sleep(30);
  try { return await fn(); } finally {
    for (const k of keys.reverse()) keyUp(k);
  }
}

async function click(x, y, { button = 'left', count = 1, modifiers = [] } = {}) {
  if (x != null) await move(x, y);
  const [down, up] = BTN[button];
  await withModifiers(modifiers, async () => {
    for (let i = 0; i < count; i++) {
      send([mouseEv(down)]);
      await sleep(35);
      send([mouseEv(up)]);
      if (i < count - 1) await sleep(70);
    }
  });
  state.acted = true;
  state.lastPos = cursor();
}

async function mouseDown() { send([mouseEv(M.LDOWN)]); state.acted = true; }
async function mouseUp() { send([mouseEv(M.LUP)]); state.acted = true; }

async function drag(x0, y0, x1, y1, { modifiers = [] } = {}) {
  await move(x0, y0);
  await withModifiers(modifiers, async () => {
    send([mouseEv(M.LDOWN)]);
    await sleep(90);
    state.busy = true;
    try {
      const steps = 18;
      for (let i = 1; i <= steps; i++) {
        moveRaw(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
        await sleep(12);
      }
    } finally { state.busy = false; }
    await sleep(90);
    send([mouseEv(M.LUP)]);
  });
  state.lastPos = cursor();
}

async function scroll(direction, amount = 3, { modifiers = [] } = {}) {
  const horizontal = direction === 'left' || direction === 'right';
  const sign = direction === 'up' || direction === 'right' ? 1 : -1;
  await withModifiers(modifiers, async () => {
    for (let i = 0; i < amount; i++) {
      send([mouseEv(horizontal ? M.HWHEEL : M.WHEEL, sign * 120)]);
      await sleep(18);
    }
  });
  state.acted = true;
}

// ---- keyboard ----
const VK = {
  return: 0x0d, enter: 0x0d, tab: 0x09, escape: 0x1b, esc: 0x1b, backspace: 0x08, delete: 0x2e, del: 0x2e,
  space: 0x20, up: 0x26, down: 0x28, left: 0x25, right: 0x27, home: 0x24, end: 0x23,
  pageup: 0x21, prior: 0x21, pgup: 0x21, pagedown: 0x22, next: 0x22, pgdn: 0x22, insert: 0x2d, ins: 0x2d,
  ctrl: 0x11, control: 0x11, alt: 0x12, shift: 0x10, super: 0x5b, win: 0x5b, windows: 0x5b, cmd: 0x5b, meta: 0x5b,
  capslock: 0x14, numlock: 0x90, scrolllock: 0x91, print: 0x2c, printscreen: 0x2c, pause: 0x13, menu: 0x5d, apps: 0x5d,
  plus: 0xbb, equal: 0xbb, minus: 0xbd, comma: 0xbc, period: 0xbe, slash: 0xbf, backslash: 0xdc,
  semicolon: 0xba, apostrophe: 0xde, grave: 0xc0, bracketleft: 0xdb, bracketright: 0xdd,
  volumeup: 0xaf, volumedown: 0xae, volumemute: 0xad, medianext: 0xb0, mediaprev: 0xb1, mediaplay: 0xb3,
};
const EXTENDED = new Set([0x26, 0x28, 0x25, 0x27, 0x24, 0x23, 0x21, 0x22, 0x2d, 0x2e, 0x5b, 0x5d, 0x2c]);

function resolveKey(name) {
  const raw = String(name);
  const n = raw.toLowerCase().replace(/[_\s-]/g, '');
  if (VK[n] != null) return { vk: VK[n], shift: false };
  const f = /^f(\d{1,2})$/.exec(n);
  if (f && +f[1] >= 1 && +f[1] <= 24) return { vk: 0x6f + +f[1], shift: false };
  if (raw.length === 1) {
    const r = VkKeyScanW(raw.charCodeAt(0));
    if (r !== -1) return { vk: r & 0xff, shift: !!((r >> 8) & 1) };
  }
  throw new Error(`Unknown key "${raw}"`);
}
function keyDown(k) {
  send([keyEv(k.vk, MapVirtualKeyW(k.vk, 0), EXTENDED.has(k.vk) ? K.EXT : 0)]);
}
function keyUp(k) {
  send([keyEv(k.vk, MapVirtualKeyW(k.vk, 0), K.UP | (EXTENDED.has(k.vk) ? K.EXT : 0))]);
}

function parseCombo(text) {
  let s = String(text).trim();
  const parts = [];
  if (s === '+') return [resolveKey('plus')];
  if (s.endsWith('++')) { s = s.slice(0, -2); parts.push(...s.split('+').filter(Boolean), 'plus'); }
  else parts.push(...s.split('+').map((p) => p.trim()).filter(Boolean));
  const keys = parts.map(resolveKey);
  // A shifted character such as "?" needs shift held unless the combo already has it.
  if (keys.some((k) => k.shift) && !keys.some((k) => k.vk === 0x10)) keys.unshift({ vk: 0x10, shift: false });
  return keys;
}

async function key(text, repeat = 1) {
  const keys = parseCombo(text);
  for (let i = 0; i < repeat; i++) {
    for (const k of keys) { keyDown(k); await sleep(12); }
    await sleep(25);
    for (const k of [...keys].reverse()) { keyUp(k); await sleep(8); }
    if (i < repeat - 1) await sleep(30);
  }
  state.acted = true;
}

async function holdKey(text, seconds) {
  const keys = parseCombo(text);
  for (const k of keys) keyDown(k);
  try { await sleep(seconds * 1000); } finally { for (const k of [...keys].reverse()) keyUp(k); }
  state.acted = true;
}

async function type(text) {
  const s = String(text).replace(/\r\n/g, '\n');
  let batch = [];
  const flush = async () => { if (batch.length) { send(batch); batch = []; await sleep(6); } };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\n' || ch === '\t') {
      await flush();
      await key(ch === '\n' ? 'Return' : 'Tab');
      continue;
    }
    const code = s.charCodeAt(i);
    batch.push(keyEv(0, code, K.UNICODE), keyEv(0, code, K.UNICODE | K.UP));
    if (batch.length >= 24) await flush();
  }
  await flush();
  state.acted = true;
}

// Release anything the agent might have left held when a run is interrupted.
function releaseAll() {
  try {
    send([mouseEv(M.LUP)]);
    for (const vk of [0x10, 0x11, 0x12, 0x5b]) send([keyEv(vk, MapVirtualKeyW(vk, 0), K.UP | (EXTENDED.has(vk) ? K.EXT : 0))]);
  } catch {}
}

function resetTakeover() { state.lastPos = null; state.acted = false; state.busy = false; state.away = 0; }
// True when the real mouse has moved away from where the agent left it.
function userMoved(threshold = 30) {
  if (!state.acted || state.busy || !state.lastPos) return false;
  const c = cursor();
  // A bump, a twitch, or a program nudging the pointer is not a takeover: the pointer has to be well
  // away from where Halo left it on several checks in a row.
  const far = Math.hypot(c.x - state.lastPos.x, c.y - state.lastPos.y) > threshold;
  state.away = far ? (state.away || 0) + 1 : 0;
  return state.away >= 3;
}
function syncCursor() { state.lastPos = cursor(); state.away = 0; }

module.exports = {
  sleep, cursor, move, click, mouseDown, mouseUp, drag, scroll, key, holdKey, type, releaseAll,
  resetTakeover, userMoved, syncCursor, hasActed: () => state.acted,
  foreground: () => GetForegroundWindow(),
  setForeground: (h) => { try { return h ? SetForegroundWindow(h) : false; } catch { return false; } },
};
