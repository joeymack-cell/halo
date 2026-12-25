// Main process: windows, hotkeys, and the loop that turns a request into actions.
const { app, BrowserWindow, globalShortcut, ipcMain, protocol, net, screen, session, Tray, Menu, nativeImage, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const koffi = require('koffi');
const config = require('./config');
const input = require('./input');
const scr = require('./screen');
const space = require('./space');
const { ApiBrain } = require('./brain-api');
const { ClaudeCodeBrain } = require('./brain-cc');
const listen = require('./listen');
const tools = require('./tools');
const memory = require('./memory');

const ROOT = path.join(__dirname, '..');
const ARGS = process.argv.slice(1);
const SELFTEST = ARGS.includes('--selftest');
const argValue = (name) => { const a = ARGS.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : null; };

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

// This app was first built under the working name "Freefall". Carry its settings and the
// downloaded speech model over to the new name, once, before anything opens the data folder.
(function migrateFromFreefall() {
  try {
    const now = app.getPath('userData');
    const old = path.join(app.getPath('appData'), 'freefall');
    if (fs.existsSync(old) && !fs.existsSync(path.join(now, 'config.json')) && path.resolve(old).toLowerCase() !== path.resolve(now).toLowerCase()) {
      if (fs.existsSync(now)) fs.rmSync(now, { recursive: true, force: true });
      fs.renameSync(old, now);
    }
    const file = path.join(now, 'config.json');
    if (fs.existsSync(file)) {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved.name === 'Freefall') { saved.name = 'Halo'; saved.micMode = 'open'; saved.speak = false; fs.writeFileSync(file, JSON.stringify(saved, null, 2)); }
    }
  } catch (err) { console.warn('Settings were not carried over:', err.message); }
})();

if (!app.requestSingleInstanceLock()) app.quit();

let overlay = null, panel = null, tray = null;
let overlayDirty = false, cardsUp = false;
const brains = {};
let run = null;                 // { ac, done }
let confirmWait = null;         // { id, resolve, timer }
let confirmSeq = 0;
let lastInteraction = 0, lastVoiceCommand = 0;
const CONTINUE_MS = 9000; // speech this soon after a spoken command is treated as the rest of it
let lastAssistantSpoke = 0, assistantAskedQuestion = false, lastAction = 0, lastPanelTouch = 0, drawingsVisible = false;
let lastForeground = null;
let quitting = false;

const cfg = () => config.load();
const toPanel = (m) => {
  if (SELFTEST && m.type !== 'delta' && m.type !== 'selftest-stt' && m.type !== 'selftest-voice' && m.type !== 'config') { try { fs.appendFileSync(path.join(ROOT, 'selftest', 'events.log'), JSON.stringify(m) + '\n'); } catch {} }
  if (SELFTEST && m.type === 'speak') return; // stay quiet during tests
  // There is no chat window: whatever Claude says is written on the screen under the bar.
  if (m.type === 'delta') toOverlay({ op: 'say', text: m.text, append: true });
  else if (m.type === 'assistant') {
    // One answer at a time: if what Halo just drew already says this, the drawing is the answer.
    if (/^\W*not for me\W*$/i.test(m.text)) { toOverlay({ op: 'unsay' }); if (run) run.notForMe = true; }
    else if (run && run.drawn && repeats(m.text, run.drawn)) toOverlay({ op: 'unsay' });
    else autoPlace(m.text).catch(() => {}).then(() => toOverlay({ op: 'say', text: m.text, hold: !!run }));
  }
  else if (m.type === 'error') toOverlay({ op: 'say', text: m.text, kind: 'error', hold: false });
  else if (m.type === 'note') toOverlay({ op: 'say', text: m.text, kind: 'note', hold: false });
  if (panel && !panel.isDestroyed()) panel.webContents.send('event', m);
};
// Does a reply mostly repeat words that are already drawn on the screen?
function repeats(reply, drawn) {
  const words = (s) => String(s).toLowerCase().match(/[a-z0-9']{3,}/g) || [];
  const have = new Set(words(drawn));
  const said = words(reply);
  if (said.length < 4) return false;
  return said.filter((w) => have.has(w)).length / said.length >= 0.6;
}

function toOverlay(m) {
  if (!overlay || overlay.isDestroyed()) return;
  if (m.op === 'draw' && run) run.drawn = `${run.drawn || ''} ${(m.shapes || []).map((s) => [s.title, s.text, s.label, ...(s.lines || [])].filter(Boolean).join(' ')).join(' ')}`;
  if (m.op === 'draw') drawingsVisible = true;
  if (m.op === 'draw' && (m.shapes || []).some((s) => s.type === 'card' || s.type === 'timer' || s.type === 'showcase' || s.pin)) cardsUp = true;
  if (m.op === 'clear') drawingsVisible = false;
  if (m.op === 'draw' || m.op === 'say' || (m.op === 'glow' && m.on) || (m.op === 'status' && m.text)) overlayDirty = true;
  overlay.webContents.send('overlay', m);
}

// ---------- models ----------
// The Claude Code login needs the full id for Opus 5.6: its "opus" alias still means an older Opus.
const MODELS = [
  { label: 'Opus 5.6 (most capable)', cc: 'claude-opus-5-6', api: 'claude-opus-5-6' },
  { label: 'Sonnet (faster)', cc: 'sonnet', api: 'claude-sonnet-5-6' },
];

// ---------- fonts ----------
// Every choice is a font already on this PC, so nothing is downloaded.
const FONTS = {
  Modern: '"Inter", "Inter 18pt", "Inter 18pt 18pt", "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif',
  Windows: '"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif',
  Technical: '"Bahnschrift", "Segoe UI", system-ui, sans-serif',
  Mono: '"Cascadia Code", "Cascadia Mono", Consolas, monospace',
  Editorial: '"Sitka Text", Georgia, serif',
  Handwritten: '"Ink Free", "Segoe Print", cursive',
};
const fontStack = () => FONTS[cfg().font] || FONTS.Modern;
// Lettering the model can ask for by name, for writing and for its own replies.
const namedStack = (name) => ({ handwriting: FONTS.Handwritten, modern: FONTS.Modern, technical: FONTS.Technical, mono: FONTS.Mono, editorial: FONTS.Editorial })[name] || '';
const STACKS = () => Object.fromEntries(['handwriting', 'modern', 'technical', 'mono', 'editorial'].map((n) => [n, namedStack(n)]));
// How replies are written right now: the saved style, plus anything asked for this one reply.
let replyOnce = null;
// With replies set to "auto", look at the screen before writing: stay under the bar if that spot is
// clear, otherwise write in the largest open area. If the whole screen is busy, put a glass plate behind the words.
async function autoPlace(text) {
  const s = { where: cfg().replyPlace, at: cfg().replyAt, ...(replyOnce || {}) };
  if (s.where !== 'auto' || Array.isArray(s.at) || !overlay || overlay.isDestroyed()) return;
  const shot = await scr.screenshot();
  const g = scr.geometry(), k = g.shotW / g.dipW;
  const big = ({ large: 1.45, huge: 2.3, small: 0.8 })[cfg().replySize] || 1;
  const wantW = 600 * k, wantH = Math.min(420, (Math.ceil(String(text).length / (52 / big)) * 28 * big + 24)) * k;
  const cx = g.shotW / 2, top = 52 * k;
  if (space.busyIn(shot.image, [cx - wantW / 2, top, cx + wantW / 2, top + wantH]) < 0.1) return sendPlace({ where: 'top', at: null });
  const areas = space.freeAreas(shot.image, { count: 5, minW: 360 * k, minH: Math.min(wantH, 200 * k) });
  if (!areas.length) return sendPlace({ where: 'top', at: null, backed: true });
  // Of the areas that fit, take the one closest to the bar, so the eye does not have to travel far.
  const fits = areas.filter((r) => r.y1 - r.y0 >= wantH);
  const pick = (fits.length ? fits : areas).sort((p, q) => Math.hypot((p.x0 + p.x1) / 2 - cx, p.y0) - Math.hypot((q.x0 + q.x1) / 2 - cx, q.y0))[0];
  const pad = 28 * k, w = Math.min(wantW, pick.x1 - pick.x0 - pad * 2);
  // Sit on the side of the area nearest the middle of the screen.
  const x = (pick.x0 + pick.x1) / 2 < cx ? pick.x1 - pad - w : pick.x0 + pad;
  sendPlace({ at: [Math.round(Math.max(pick.x0 + pad, x)), Math.round(pick.y0 + pad)], width: w / k, backed: pick.y1 - pick.y0 < wantH });
}

function sendPlace(over) {
  if (!overlay || overlay.isDestroyed()) return;
  const s = { where: cfg().replyPlace, at: cfg().replyAt, size: cfg().replySize, font: cfg().replyFont, seconds: cfg().replySeconds, ...(replyOnce || {}), ...(over || {}) };
  overlay.webContents.send('overlay', { op: 'place', where: s.where, at: Array.isArray(s.at) ? scr.shotToDip(s.at) : null, size: s.size, font: namedStack(s.font), seconds: s.seconds, width: s.width, backed: !!s.backed });
}
const sendFont = () => {
  if (!overlay || overlay.isDestroyed()) return;
  overlay.webContents.send('overlay', { op: 'font', family: fontStack(), cps: cfg().writeSpeed, stacks: STACKS(), drawStyle: cfg().drawStyle });
  sendPlace();
};
// The reply_style tool: change where, how big, in what lettering, and for how long replies are written.
async function replyStyle(inp) {
  const patch = {}, said = [];
  if (Array.isArray(inp.at) && inp.at.length === 2) { patch.replyAt = inp.at.map(Number); said.push(`position [${patch.replyAt}]`); }
  else if (inp.where) { patch.replyPlace = inp.where; patch.replyAt = null; said.push(`position ${inp.where}`); }
  if (inp.size) { patch.replySize = inp.size; said.push(`size ${inp.size}`); }
  if (inp.font) { patch.replyFont = inp.font === 'default' ? '' : inp.font; said.push(`font ${inp.font}`); }
  if (typeof inp.stay_seconds === 'number') { patch.replySeconds = Math.max(0, inp.stay_seconds); said.push(patch.replySeconds === 0 ? 'stays until the next request' : `stays ${patch.replySeconds} seconds`); }
  if (!said.length) return '';
  if (inp.just_this_reply) {
    replyOnce = { ...(replyOnce || {}) };
    if ('replyAt' in patch) replyOnce.at = patch.replyAt;
    if ('replyPlace' in patch) replyOnce.where = patch.replyPlace;
    if ('replySize' in patch) replyOnce.size = patch.replySize;
    if ('replyFont' in patch) replyOnce.font = patch.replyFont;
    if ('replySeconds' in patch) replyOnce.seconds = patch.replySeconds;
    sendPlace();
  } else await applyConfig(patch);
  return said.join(', ');
}

// ---------- windows ----------
function createOverlay() {
  const b = scr.display().bounds;
  overlay = new BrowserWindow({
    // One pixel short of the screen, so Windows does not treat it as a fullscreen app.
    x: b.x, y: b.y, width: b.width, height: b.height - 1,
    transparent: true, frame: false, resizable: false, movable: false, focusable: false,
    skipTaskbar: true, hasShadow: false, show: false, backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  // Clicks pass straight through the overlay, but it is told where the mouse is, so the close
  // button on a card can ask to become clickable while the pointer is over it.
  overlay.setIgnoreMouseEvents(true, { forward: true });
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.loadURL('app://halo/ui/overlay.html');
  overlay.once('ready-to-show', () => { overlay.showInactive(); applyProtection(); });
  overlay.webContents.on('did-finish-load', sendFont);
}

const PILL_H = 44;
function panelBounds(tall = false) {
  const wa = scr.display().workArea;
  // A slim pill at the top centre of the screen.
  const w = 340, h = tall ? PILL_H + 150 : PILL_H;
  return { x: Math.round(wa.x + (wa.width - w) / 2), y: wa.y + 6, width: w, height: h };
}

function createPanel() {
  panel = new BrowserWindow({
    ...panelBounds(), frame: false, transparent: true, resizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, hasShadow: false, show: false, backgroundColor: '#00000000', title: cfg().name,
    icon: appIcon(64),
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  panel.setAlwaysOnTop(true, 'screen-saver');
  panel.loadURL('app://halo/ui/panel.html');
  panel.on('focus', () => { lastPanelTouch = Date.now(); });
  panel.on('blur', () => { lastPanelTouch = Date.now(); });
  panel.on('close', (e) => { if (!quitting) { e.preventDefault(); panel.hide(); } });
}

function setPanelTall(tall) {
  if (!panel || panel.isDestroyed()) return;
  const [x, y] = panel.getPosition();
  panel.setBounds({ x, y, width: panelBounds().width, height: panelBounds(tall).height });
}

function showPanel(focus = true) {
  if (!panel) return;
  if (focus) { panel.show(); panel.focus(); toPanel({ type: 'focus-input' }); } else panel.showInactive();
  panel.moveTop();
}

// A coral dot, drawn in code so the app needs no image files.
function appIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2, r = size * 0.42;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const d = Math.hypot(x - c, y - c);
    const a = Math.max(0, Math.min(1, r - d + 0.5));
    const inner = d < r * 0.38 ? 1 : 0;
    const i = (y * size + x) * 4;
    buf[i] = inner ? 0x14 : 0x4a; buf[i + 1] = inner ? 0x15 : 0x70; buf[i + 2] = inner ? 0x17 : 0xe8; buf[i + 3] = Math.round(a * 255);
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function createTray() {
  tray = new Tray(appIcon(32));
  tray.setToolTip(cfg().name);
  tray.on('click', () => showPanel(true));
  buildTrayMenu();
}

// All settings live here, since the bar itself is only a text box and a microphone.
function buildTrayMenu() {
  if (!tray) return;
  const c = cfg();
  const current = scr.display();
  const radio = (label, key, value) => ({ label, type: 'radio', checked: c[key] === value, click: () => applyConfig({ [key]: value }) });
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Open ${c.name}`, click: () => showPanel(true) },
    { label: 'Stop', click: () => stopRun('stopped') },
    { label: 'Clear drawings', click: clearDrawings },
    { label: 'New conversation', click: async () => { await stopRun('stopped'); brain().reset(); clearDrawings(); toOverlay({ op: 'unsay' }); } },
    { type: 'separator' },
    { label: 'Claude brain', submenu: [radio('Claude Code login (your plan)', 'brain', 'claude-code'), radio('Claude API (Console credits)', 'brain', 'api')] },
    { label: 'Model', submenu: MODELS.map((m) => ({ label: m.label, type: 'radio', checked: c.ccModel === m.cc, click: () => applyConfig({ ccModel: m.cc, apiModel: m.api }) })) },
    { label: 'Microphone', submenu: [radio('On (always listening)', 'micMode', 'open'), radio('Muted', 'micMode', 'off'), radio('Push to talk', 'micMode', 'push')] },
    { label: 'Screen', submenu: screen.getAllDisplays().map((d, i) => ({
      label: `Screen ${i + 1} · ${Math.round(d.size.width * d.scaleFactor)}×${Math.round(d.size.height * d.scaleFactor)}${d.id === screen.getPrimaryDisplay().id ? ' (main)' : ''}`,
      type: 'radio', checked: d.id === current.id, click: () => applyConfig({ displayId: d.id }),
    })) },
    { label: 'Reply position', submenu: ["auto","top","top-left","top-right","left","right","center","bottom","bottom-left","bottom-right"].map((name) => radio(name.replace('-', ' '), 'replyPlace', name)) },
    { label: 'Drawing style', submenu: [radio('Hand-drawn', 'drawStyle', 'hand'), radio('Clean', 'drawStyle', 'clean')] },
    { label: 'Reply size', submenu: [radio('Small', 'replySize', 'small'), radio('Medium', 'replySize', 'medium'), radio('Large', 'replySize', 'large'), radio('Huge', 'replySize', 'huge')] },
    { label: 'Font', submenu: Object.keys(FONTS).map((name) => radio(name, 'font', name)) },
    { label: 'Read replies aloud', type: 'checkbox', checked: !!c.speak, click: (item) => applyConfig({ speak: item.checked }) },
    { label: 'Show bar and drawings in screen recordings', type: 'checkbox', checked: !!c.visibleInRecordings, click: (item) => applyConfig({ visibleInRecordings: item.checked }) },
    { type: 'separator' },
    { label: 'Open memory folder', click: () => require('electron').shell.openPath(memory.where()) },
    { label: 'Open settings file', click: () => require('electron').shell.openPath(config.file()) },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
}

async function applyConfig(patch) {
  const allowed = ['brain', 'micMode', 'speak', 'displayId', 'visibleInRecordings', 'font', 'ccModel', 'apiModel', 'replyPlace', 'replyAt', 'replySize', 'replyFont', 'replySeconds', 'drawStyle'];
  const clean = Object.fromEntries(Object.entries(patch || {}).filter(([k]) => allowed.includes(k)));
  if ('brain' in clean || 'displayId' in clean || 'ccModel' in clean) await stopRun('stopped');
  config.save(clean);
  if ('ccModel' in clean) { for (const b of Object.values(brains)) b.reset(); toOverlay({ op: 'say', text: `Now running on ${(MODELS.find((m) => m.cc === clean.ccModel) || { label: clean.ccModel }).label}.`, kind: 'note', hold: false }); }
  if ('displayId' in clean) {
    const nb = scr.display().bounds;
    overlay.setBounds({ ...nb, height: nb.height - 1 });
    panel.setBounds(panelBounds());
    for (const b of Object.values(brains)) b.reset(); // screenshot size may have changed
  }
  if (!clean.speak && 'speak' in clean) toPanel({ type: 'stop-speaking' });
  applyProtection();
  buildTrayMenu();
  if ('replyPlace' in clean && !('replyAt' in clean)) config.save({ replyAt: null }); // a named spot replaces an exact one
  if (Object.keys(clean).some((k) => k.startsWith('reply')) || 'drawStyle' in clean) sendFont();
  if ('font' in clean) { sendFont(); toOverlay({ op: 'say', text: `Font: ${clean.font}. This is how I'll write from now on.`, kind: 'note', hold: false }); }
  toPanel({ type: 'config', ...publicState() });
  if ('brain' in clean) toOverlay({ op: 'say', text: `Now using ${brain().label()}.`, kind: 'note', hold: false });
  if ('micMode' in clean) toOverlay({ op: 'say', text: { push: 'Push to talk: press the talk hotkey or the mic.', open: 'Mic on.', off: 'Mic muted. Click the mic in the bar to unmute.' }[clean.micMode], kind: 'note', hold: false });
}

// ---------- hiding our own UI from screenshots ----------
// Claude should see the desktop, not this app's bar and drawings. Windows can exclude a window
// from capture; either keep that on always, or switch it on only for the instant of each screenshot.
function setProtected(on) {
  for (const w of [overlay, panel]) if (w && !w.isDestroyed()) w.setContentProtection(on);
}
function applyProtection() { setProtected(!cfg().visibleInRecordings); }
scr.setCaptureHooks({
  before: async () => {
    if (!cfg().visibleInRecordings) return;
    const uiOnScreen = overlayDirty || cardsUp || (panel && panel.isVisible());
    if (!uiOnScreen) return;
    setProtected(true);
    await input.sleep(70);
  },
  after: async () => { if (cfg().visibleInRecordings) setProtected(false); },
});

function clearDrawings(keepCards = false) { keepCards = keepCards === true; toOverlay({ op: 'clear', keepCards }); if (!keepCards) toOverlay({ op: 'unsay' }); if (!keepCards) cardsUp = false; if (!run && !cardsUp) overlayDirty = false; }

// ---------- brains ----------
function brain() {
  const kind = cfg().brain === 'api' ? 'api' : 'claude-code';
  if (!brains[kind]) {
    const Brain = kind === 'api' ? ApiBrain : ClaudeCodeBrain;
    brains[kind] = new Brain({
      cfg,
      ctx: {
        overlay: toOverlay,
        confirm: askConfirm,
        // When Halo itself needs to press Escape, step aside so the key reaches the app instead of cancelling Halo.
        ownEscape: (pressing) => { if (pressing) escapeOff(); else if (run) escapeOn(); },
        replyStyle,
        activity: (label, name) => {
          lastAction = Date.now();
          toPanel({ type: 'activity', label });
          toOverlay({ op: 'status', text: label });
          // The glow round the screen means one thing: Halo has the mouse and keyboard.
          if (tools.ACTS_ON_SCREEN.has(name) && name !== 'wait') toOverlay({ op: 'glow', on: true });
        },
      },
      emit: (type, text) => toPanel({ type: type === 'delta' ? 'delta' : 'assistant', text }),
    });
  }
  return brains[kind];
}

function askConfirm(summary) {
  return new Promise((resolve) => {
    const id = ++confirmSeq;
    const finish = (ok) => {
      if (!confirmWait || confirmWait.id !== id) return;
      clearTimeout(confirmWait.timer);
      confirmWait = null;
      toPanel({ type: 'confirm-done' });
      panel.setIgnoreMouseEvents(false);
      setPanelTall(false);
      resolve(ok);
    };
    confirmWait = { id, finish, timer: setTimeout(() => finish(false), 90000) };
    panel.setIgnoreMouseEvents(false);
    setPanelTall(true);
    showPanel(false);
    input.resetTakeover(); // reaching for the Yes button must not count as taking over
    toPanel({ type: 'confirm', id, summary });
    if (cfg().speak) toPanel({ type: 'speak', text: `${summary} Should I go ahead?` });
  });
}

// ---------- the request loop ----------
const STOP_WORDS = /^(stop|cancel|wait|hold on|pause|never ?mind|that'?s enough)\b/i;
const YES = /^(yes|yeah|yep|yup|sure|ok(ay)?|go ahead|do it|approved?|confirm)\b/i;
const NO = /^(no|nope|don'?t|stop|cancel|deny|denied|never ?mind)\b/i;

// Open mic: gather what is going on right now and let listen.js weigh it.
const ACK = /^(?:ok(?:ay)?|k|got it|gotcha|i see|cool|nice|sweet|great|perfect|awesome|good|alright|all right|right|sure|yep|yeah|yup|thanks|thank you|thanks halo|makes sense|understood|sounds good|that'?s (?:fine|good|great|it|all))(?:[,.!\s]+(?:ok(?:ay)?|cool|thanks|thank you|got it|halo))*$/i;
let lastIgnored = null, ignoredTimer = null;
let heardWithoutName = false;
let heldByCard = false;
function listenState() {
  const now = Date.now();
  return {
    running: !!run,
    confirmPending: !!confirmWait,
    msSinceInteraction: now - lastInteraction,
    msSinceAssistantSpoke: now - lastAssistantSpoke,
    assistantAskedQuestion,
    msSinceAction: now - lastAction,
    panelFocused: !!(panel && panel.isFocused()),
    msSincePanelTouched: now - lastPanelTouch,
    drawingsVisible,
  };
}

async function handleUserText(text, source) {
  text = String(text || '').trim();
  if (!text) return;
  lastInteraction = Date.now();
  toPanel({ type: 'stop-speaking' });
  const bare = text.replace(/[.!?,]+$/g, '').trim();

  // Two commands the app handles itself, spoken or typed, with or without its name.
  const own = bare.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim().replace(new RegExp(`^(hey |ok |okay )?${cfg().name.toLowerCase()} | ${cfg().name.toLowerCase()}$`, 'g'), '').replace(/^please | please$| now$/g, '').trim();
  if (/^(shut ?down|shut it down|turn off|turn yourself off|power off|power down|quit|exit)$/.test(own)) return shutDown();
  if (source === 'voice' && /^(mute|mute yourself|mute the mic|mute the microphone|mute your mic|stop listening)$/.test(own)) {
    toPanel({ type: 'stop-speaking' });
    return applyConfig({ micMode: 'off' });
  }

  if (confirmWait && (YES.test(bare) || NO.test(bare))) {
    toPanel({ type: 'user', text });
    confirmWait.finish(YES.test(bare) && !NO.test(bare));
    return;
  }
  if (run && STOP_WORDS.test(bare) && bare.split(/\s+/).length <= 4) {
    toPanel({ type: 'user', text });
    await stopRun('stopped');
    return;
  }
  toPanel({ type: 'user', text });
  if (run) await stopRun('redirected');
  startRun(text, source);
}

// While Halo is working, Escape cancels it. The key is only claimed for that time, so Escape works
// normally everywhere else.
let escapeHeld = false;
function escapeOn() { if (escapeHeld) return; try { escapeHeld = globalShortcut.register('Escape', () => { toPanel({ type: 'stop-speaking' }); stopRun('stopped'); }); } catch {} }
function escapeOff() { if (!escapeHeld) return; try { globalShortcut.unregister('Escape'); } catch {} escapeHeld = false; }

function startRun(text, source) {
  escapeOn();
  if (replyOnce) { replyOnce = null; sendPlace(); } // a one-reply style ends when the next request starts
  const ac = new AbortController();
  const b = brain();
  clearDrawings(true); // lists and schedules the user asked to have put up stay until taken down
  input.resetTakeover();
  overlayDirty = true;
  toOverlay({ op: 'unsay' });
  // No screen glow yet: while Halo is only thinking, the bar itself glows orange.
  toOverlay({ op: 'status', text: 'Thinking' });
  toPanel({ type: 'status', running: true, label: 'Thinking' });
  // Typing in the bar leaves the bar focused; give the keyboard back to the app the user was in.
  if (panel.isFocused()) { panel.blur(); if (lastForeground) input.setForeground(lastForeground); }

  const state = { ac, reason: null, text, source, startedAt: Date.now() };
  state.done = (async () => {
    try {
      // Speech picked up without the name is marked, so the model can decline it if it was not meant for Halo.
      const marked = source === 'voice' && heardWithoutName ? `[heard] ${text}` : text;
      heardWithoutName = false;
      const res = await b.send(marked, { signal: ac.signal });
      // Keep a record of what each request used, so usage can be looked at later (usage.jsonl in the settings folder).
      if (res && res.usage) {
        const u = res.usage, row = { at: new Date().toISOString(), in: u.input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0, out: u.output_tokens || 0, steps: u.turns, notionalUsd: u.cost };
        toPanel({ type: 'usage', ...row });
        try { fs.appendFileSync(path.join(app.getPath('userData'), 'usage.jsonl'), JSON.stringify(row) + '\n'); } catch {}
      }
      if (res && res.text && !state.notForMe && !ac.signal.aborted) toPanel({ type: 'speak', text: res.text });
      state.reply = res && res.text;
      if (res && res.text) { lastAssistantSpoke = Date.now(); assistantAskedQuestion = /\?\s*$/.test(res.text.trim()); }
    } catch (err) {
      state.failed = String(err && err.message ? err.message : err).slice(0, 200);
      if (!ac.signal.aborted) toPanel({ type: 'error', text: String(err && err.message ? err.message : err) });
    } finally {
      input.releaseAll();
      if (confirmWait) confirmWait.finish(false);
      if (run === state) { run = null; escapeOff(); }
      memory.journal({ request: text, source, reply: state.reply, outcome: { takeover: 'the user took over with the mouse before it finished', stopped: 'the user stopped it', redirected: 'the user interrupted with a new request' }[state.reason] || (state.failed ? `failed: ${state.failed}` : 'done') });
      panel.setIgnoreMouseEvents(false);
      toOverlay({ op: 'glow', on: false });
      toOverlay({ op: 'status', text: '' });
      toPanel({ type: 'status', running: false });
      toOverlay({ op: 'release' });
      if (state.reason === 'takeover') toPanel({ type: 'note', text: 'You took the mouse, so I stopped. Say "continue" to pick up where I left off.' });
      else if (state.reason === 'stopped') toPanel({ type: 'note', text: 'Stopped.' });
      lastInteraction = Date.now();
      // Drawings stay up after the run; only the glow and status chip go away.
    }
  })();
  run = state;
}

// "Shut down": let go of the mouse and keyboard, stop anything in progress, and exit completely.
async function shutDown() {
  toOverlay({ op: 'say', text: 'Shutting down.', kind: 'note', hold: true });
  await stopRun('stopped');
  input.releaseAll();
  toOverlay({ op: 'clear' });
  toOverlay({ op: 'glow', on: false });
  quitting = true;
  setTimeout(() => app.quit(), 700);
}

async function stopRun(reason) {
  const r = run;
  if (!r) return;
  r.reason = r.reason || reason;
  r.ac.abort();
  await Promise.race([r.done, input.sleep(6000)]);
}

// Moving the real mouse while Claude is driving hands control back.
setInterval(() => {
  if (!run || !panel || panel.isDestroyed()) return;
  if (confirmWait) return;
  // Once Claude starts acting, its clicks pass through the bar instead of landing on it.
  panel.setIgnoreMouseEvents(input.hasActed());
  // Taking over means moving the mouse a real distance (takeoverCm), not brushing it. 0 turns this off.
  const cm = Number(cfg().takeoverCm);
  if (cm > 0 && input.userMoved(cm * scr.display().scaleFactor * 96 / 2.54)) stopRun('takeover');
}, 80);

// Show Halo's own pointer wherever it has the mouse, so the user can watch it work.
let ptrShown = false;
setInterval(() => {
  if (!overlay || overlay.isDestroyed()) return;
  const driving = !!run && input.hasActed();
  if (!driving) { if (ptrShown) { ptrShown = false; overlay.webContents.send('overlay', { op: 'cursor', at: null }); } return; }
  try {
    const c = input.cursor();
    overlay.webContents.send('overlay', { op: 'cursor', at: scr.shotToDip(scr.physToShot([c.x, c.y])), name: cfg().name });
    ptrShown = true;
  } catch {}
}, 33);

// Remember which app the user was last in, so typing can be sent back to it.
setInterval(() => {
  if (!panel || panel.isDestroyed()) return;
  try {
    const fg = input.foreground();
    if (!fg) return;
    const mine = [panel, overlay].filter(Boolean).map((w) => w.getNativeWindowHandle().readBigUInt64LE(0));
    if (!mine.includes(BigInt(koffi.address(fg)))) lastForeground = fg;
  } catch {}
}, 400);

// ---------- IPC ----------
function publicState() {
  const current = scr.display();
  return {
    cfg: cfg(),
    fontStack: fontStack(),
    brainLabel: brain().label(),
    displays: screen.getAllDisplays().map((d, i) => ({
      id: d.id, current: d.id === current.id,
      label: `Screen ${i + 1} · ${Math.round(d.size.width * d.scaleFactor)}×${Math.round(d.size.height * d.scaleFactor)}${d.id === screen.getPrimaryDisplay().id ? ' (main)' : ''}`,
    })),
  };
}

function registerIpc() {
  ipcMain.handle('get-state', () => publicState());
  ipcMain.on('user-text', (_e, m) => handleUserText(m.text, m.source));
  // Live feedback while the user is still talking: show what has been caught so far.
  ipcMain.on('overlay-hit', (_e, over) => {
    if (!overlay || overlay.isDestroyed()) return;
    const driving = !!run && input.hasActed(); // Halo's own clicks must never land on its overlay
    overlay.setIgnoreMouseEvents(!(over && !driving), { forward: true });
    // A drag in progress keeps hold of the mouse even if the pointer outruns the card.
    heldByCard = !!over && !driving;
  });
  ipcMain.on('copy-text', (_e, t) => { if (typeof t === 'string' && t.length < 20000) clipboard.writeText(t); });
  ipcMain.on('card-closed', (_e, remaining) => {
    heldByCard = false;
    overlay.setIgnoreMouseEvents(true, { forward: true });
    if (!remaining) { cardsUp = false; if (!run) overlayDirty = drawingsVisible; }
  });
  ipcMain.on('hearing', (_e, m) => {
    // While the user is talking, nothing is written on the screen: not their words, not a reply.
    const talking = !!(m && (m.speaking || m.text));
    if (overlay && !overlay.isDestroyed()) overlay.webContents.send('overlay', { op: 'talking', on: talking });
    if (!run) toOverlay({ op: 'status', text: talking ? 'Listening…' : '' });
  });
  ipcMain.on('heard', (_e, m) => {
    if (SELFTEST) return; // the self-test only records what was heard
    if (!run) toOverlay({ op: 'status', text: '' });
    if (overlay && !overlay.isDestroyed()) overlay.webContents.send('overlay', { op: 'talking', on: false });
    if (m.mode === 'push') { lastVoiceCommand = Date.now(); return handleUserText(m.text, 'voice'); }
    const now = Date.now();
    const verdict = listen.judge(m.text, listenState(), cfg());
    const bare = verdict.text.replace(/[.!?,]+$/g, '').trim();
    const control = STOP_WORDS.test(bare) || (confirmWait && (YES.test(bare) || NO.test(bare)));
    // Still talking: more speech right after a spoken command is the rest of that command,
    // not a new one and not something that needs the name again. Start over with the whole thing.
    // It has to read like the rest of a request, though: a new instruction, or a fragment that picks up mid-sentence.
    const carriesOn = verdict.form || /^(?:and|then|also|plus|but|or|to|in|on|at|with|for|from|into|onto|the|a|an|my|that|this|after|before|until)\b/i.test(bare);
    const sideTalk = listen.RX.otherPerson.test(bare) || listen.RX.backchannel.test(bare) || listen.RX.narration.test(bare) || listen.RX.selfTalk.test(bare);
    if (run && run.source === 'voice' && !control && !confirmWait && now - run.startedAt < CONTINUE_MS && carriesOn && !sideTalk) {
      lastVoiceCommand = now;
      return handleUserText(`${run.text} ${verdict.text}`.trim(), 'voice');
    }
    // Being mid-conversation makes a real request or question easier to accept (the judge counts it),
    // but it never lets plain talk through.
    // "Halo, that was for you" sends what was just set aside.
    if (verdict.addressed && lastIgnored && now - lastIgnored.at < 60000 && /^(?:that was (?:for|to) you|that one was for you|i was (?:talking|speaking) to you|yes,? (?:that|you)|do that|go ahead(?: with that)?|did you (?:just )?hear (?:that|me|my last request)|you missed (?:that|it|what i said))\b/i.test(bare)) {
      const t = lastIgnored.text; lastIgnored = null; lastVoiceCommand = now; clearTimeout(ignoredTimer);
      return handleUserText(t, 'voice');
    }
    if (verdict.addressed) lastIgnored = null;
    if (verdict.addressed) { lastVoiceCommand = now; heardWithoutName = !verdict.reasons.some((r) => /said its name|answering a confirmation|stop word/.test(r)); handleUserText(verdict.text, 'voice'); }
    else {
      // "Okay", "got it", "thanks": they have read the reply, so take it down.
      if (!run && ACK.test(bare) && now - lastAssistantSpoke < 120000) toOverlay({ op: 'unsay' });
      toPanel({ type: 'ignored', text: m.text, score: verdict.score, reasons: verdict.reasons });
      // Anything of length that was set aside is kept for a minute, and a quiet note says so. Their words are not shown.
      if (!run && bare.split(/\s+/).length >= 5 && !ACK.test(bare)) {
        lastIgnored = { text: m.text, at: now };
        toOverlay({ op: 'status', text: `Not for me? Say "${cfg().name}, that was for you"` });
        clearTimeout(ignoredTimer); ignoredTimer = setTimeout(() => { if (!run) toOverlay({ op: 'status', text: '' }); }, 6000);
      }
    }
  });
  ipcMain.on('stop', () => stopRun('stopped'));
  ipcMain.on('quit', () => shutDown());
  ipcMain.on('hide', () => panel.hide());
  ipcMain.on('new-chat', async () => { await stopRun('stopped'); brain().reset(); clearDrawings(); });
  ipcMain.on('confirm-reply', (_e, m) => { if (confirmWait && confirmWait.id === m.id) confirmWait.finish(!!m.ok); });
  ipcMain.on('tts-state', (_e, on) => { if (!on) lastInteraction = Date.now(); });
  ipcMain.on('set-config', (_e, patch) => applyConfig(patch));
  ipcMain.on('stt-status', (_e, s) => { if (SELFTEST) console.log('stt-status', JSON.stringify(s)); if (s && s.error) toOverlay({ op: 'say', text: s.error, kind: 'error', hold: false }); });
}

function registerHotkeys() {
  const k = cfg().hotkeys;
  const bind = (accel, fn) => { try { if (!globalShortcut.register(accel, fn)) console.warn(`Hotkey ${accel} is taken by another app`); } catch (e) { console.warn(`Hotkey ${accel}: ${e.message}`); } };
  bind(k.panel, () => { if (panel.isVisible() && panel.isFocused()) panel.hide(); else showPanel(true); });
  bind(k.talk, () => { showPanel(false); toPanel({ type: 'toggle-listen' }); });
  bind(k.stop, () => { toPanel({ type: 'stop-speaking' }); stopRun('stopped'); });
  bind(k.clear, clearDrawings);
}

// ---------- startup ----------
app.whenReady().then(async () => {
  protocol.handle('app', (req) => {
    const u = new URL(req.url);
    const file = path.normalize(path.join(ROOT, decodeURIComponent(u.pathname)));
    const ok = file.startsWith(path.join(ROOT, 'ui') + path.sep) || file.startsWith(path.join(ROOT, 'node_modules') + path.sep);
    if (!ok) return new Response('Not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
  // The only permission the UI needs is the microphone.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(permission === 'media' && wc === (panel && panel.webContents)));
  session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === 'media');

  // The app's pages used to live at app://freefall; drop the speech model that address downloaded (about 1.6 GB).
  session.defaultSession.clearStorageData({ origin: 'app://freefall' }).catch(() => {});

  // Self-tests use their own memory folder so they never write test notes into the real one.
  memory.init(SELFTEST ? path.join(ROOT, 'selftest', 'memory') : (cfg().memoryDir || path.join(ROOT, 'memory')));

  registerIpc();
  createOverlay();
  createPanel();
  createTray();
  registerHotkeys();
  ipcMain.once('panel-ready', () => {
    applyProtection();
    if (SELFTEST) require('./selftest').run({ ROOT, argValue, toOverlay, toPanel, handleUserText, isRunning: () => !!run, showPanel, quit: () => { quitting = true; app.quit(); } });
    else showPanel(true);
  });
  app.on('second-instance', () => showPanel(true));
});

app.on('window-all-closed', () => {}); // stays in the tray
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  input.releaseAll();
  for (const b of Object.values(brains)) b.dispose();
});
