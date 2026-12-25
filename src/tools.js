// One implementation of every action, shared by both brains.
// Names and inputs follow Claude's computer-use toolset, plus draw / clear_drawings / confirm_action.
const memory = require('./memory');
const input = require('./input');
const scr = require('./screen');
const space = require('./space');
const fs = require('fs');
const path = require('path');
const snapSlug = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const lastCards = new Map(); // the cards drawn this session, as asked for, so they can be saved

const text = (t) => ({ type: 'text', text: t });
const COORD = { type: 'array', items: { type: 'integer' }, minItems: 2, maxItems: 2, description: '[x, y] in screenshot pixels' };
const MODS = { type: 'string', description: 'Modifier keys to hold: shift, ctrl, alt, super, or a +-joined combination' };
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const DRAW_SCHEMA = obj({
  shapes: {
    type: 'array',
    description: 'Shapes to draw over the screen. All coordinates are screenshot pixels.',
    items: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['writing', 'card', 'timer', 'spotlight', 'svg', 'curve', 'circle', 'underline', 'bracket', 'arrow', 'check', 'cross', 'star', 'box', 'highlight', 'line', 'path', 'text'], description: 'timer: a live countdown, stopwatch or clock card. spotlight: dim the whole screen except region. underline: under a word or row (from/to, or region). bracket: a brace along one side of a region. check, cross, star: small stamps at center. writing: free words anywhere, no box. card: a titled panel of rows. svg: a picture made of SVG paths (a boat, a flower, a diagram, anything). curve: a flowing line through points. circle, box, highlight, arrow, line, path: marks.' },
        size: { description: 'card: "small", "medium", "large" or "huge". writing: "small", "medium", "large", "huge", or a number of screenshot pixels for the letter height', anyOf: [{ type: 'string' }, { type: 'number' }] },
        font: { type: 'string', enum: ["default","handwriting","modern","technical","mono","editorial"], description: 'writing or card: which lettering. Leave out for the default.' },
        background: { type: 'string', description: 'card: CSS color for the panel itself, e.g. "#10243f", "rgba(255,255,255,.85)" for a light card, "navy". Use a see-through rgba to keep the glass look.' },
        text_color: { type: 'string', description: 'card: CSS color for its lettering. Pick one that reads on the background (dark text on a light card).' },
        mode: { type: 'string', enum: ['countdown', 'stopwatch', 'clock'], description: 'timer: which kind (default countdown)' },
        seconds: { type: 'number', description: 'timer: length of a countdown in seconds' },
        opacity: { type: 'number', description: 'card/timer: 0.15 to 1, how solid the panel is (1 is fully solid). spotlight: how dark the rest of the screen gets, 0.2 to 0.9 (default 0.6).' },
        bullet: { type: 'boolean', description: 'writing: put a bullet dot before it' },
        pin: { type: 'boolean', description: 'writing: keep it up across requests until cleared. card/timer: pinned, so it also survives clear_drawings and the Clear hotkey' },
        rotate: { type: 'number', description: 'writing: tilt in degrees, -45 to 45' },
        max_width: { type: 'integer', description: 'writing: wrap at this many screenshot pixels' },
        style: { type: 'string', enum: ['hand', 'clean'], description: 'hand: natural, slightly imperfect strokes and handwritten labels. clean: exact geometry. Leave out to use the user\'s default.' },
        pen: { type: 'string', enum: ['pen', 'marker', 'highlighter', 'chalk', 'neon', 'dashed'], description: 'The drawing tool. pen: a fine line (default). marker: bold. highlighter: wide and see-through, for swiping over text. chalk: rough-edged. neon: glowing. dashed: a dashed line.' },
        bend: { type: 'number', description: 'arrow/line: -1 to 1, how much it arcs and to which side. Leave out for a natural slight curve.' },
        wavy: { type: 'boolean', description: 'underline: a wavy line' },
        loops: { type: 'integer', description: 'circle/underline: 2 goes round (or under) twice, for emphasis' },
        side: { type: 'string', enum: ['left', 'right', 'top', 'bottom'], description: 'bracket: which side of the region' },
        width: { type: 'number', description: 'stroke thickness in pixels; leave out to use the pen\'s own' },
        fill: { type: 'string', description: 'CSS color to fill a closed shape with' },
        closed: { type: 'boolean', description: 'curve/path: join the end back to the start' },
        smooth: { type: 'boolean', description: 'path: flow through the points as a curve' },
        d: { type: 'string', description: 'svg: SVG path data for a single-path picture' },
        paths: { type: 'array', description: 'svg: the strokes of the picture in the order to draw them', items: { type: 'object', properties: { d: { type: 'string', description: 'SVG path data, in the box coordinate space' }, color: { type: 'string' }, fill: { type: 'string' }, width: { type: 'number' } }, required: ['d'] } },
        box: { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2, description: 'svg: [width, height] of the coordinate space your path data uses (default [100, 100]). The picture is scaled to fit region.' },
        title: { type: 'string', description: 'card: its heading, like "Today" or "Launch plan"' },
        lines: { type: 'array', items: { type: 'string' }, description: 'card: one entry per row. Write "9:00 | Standup" to get a time or label column, start a row with "[ ]" or "[x]" for a checklist item, and start one with "# " for a sub-heading.' },
        id: { type: 'string', description: 'card: a short name. Drawing a card with the same id again replaces it, which is how you update it.' },
        center: COORD,
        radius: { type: 'integer', description: 'circle radius in screenshot pixels (default 28)' },
        region: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4, description: '[x0, y0, x1, y1] for box and highlight, and where an svg picture goes' },
        from: COORD,
        to: { ...COORD, description: '[x, y] the arrow points at, or the line ends at' },
        at: { ...COORD, description: '[x, y] top-left of a text note or card. Leave it out for a card to place it in the open space at the top right.' },
        points: { type: 'array', items: COORD, description: 'freehand path points' },
        text: { type: 'string', description: 'the words of a text note' },
        label: { type: 'string', description: 'short caption placed beside a non-text shape' },
        color: { type: 'string', description: 'CSS color; defaults to the accent color' },
      },
      required: ['type'],
    },
  },
  replace: { type: 'boolean', description: 'Remove earlier drawings first (default true)' },
  duration: { type: 'number', description: 'Seconds before the drawing fades. Omit to keep it until cleared or the next request.' },
}, ['shapes']);

// Tools beyond the computer-use toolset. The API brain declares these as custom tools.
const EXTRA_TOOLS = [
  {
    name: 'draw',
    description: 'Draw and write on top of the user\'s screen, anywhere, freely. You can write words of any size in print or handwriting (type "writing"), draw pictures from SVG paths (type "svg": a boat, a flower, a diagram, a graph, a face), draw flowing curves, circle and underline things, point arrows, highlight, put up a card for a schedule or list, and work through maths or a sketch step by step. Shapes are animated in the order you list them, as if drawn by hand. Coordinates are screenshot pixels. Marks and unpinned writing are cleared when the next request starts; cards and pinned writing stay. Nothing you draw appears in your own screenshots.',
    input_schema: DRAW_SCHEMA,
  },
  {
    name: 'clear_drawings',
    description: 'Remove everything you have drawn on the screen, including cards you put up.',
    input_schema: obj({}),
  },
  {
    name: 'confirm_action',
    description: 'Ask the user to approve a consequential step before you take it: buying or paying, sending a message or email, posting publicly, deleting data, installing software, changing account or system settings, or accepting terms. Returns "approved" or "denied". Never take such a step without an approval from this tool in the same request.',
    input_schema: obj({ summary: { type: 'string', description: 'One plain sentence saying exactly what you are about to do.' } }, ['summary']),
  },
  {
    name: 'reply_style',
    description: 'Change how and where your own replies are written on the user\'s screen: position, size, font, and how long they stay. Use it whenever the user asks for your text bigger or smaller, somewhere else ("put your text over here"), in handwriting, or to stay up longer. Every field is optional; give only what should change. The change sticks for future replies unless just_this_reply is true.',
    input_schema: obj({
      where: { type: 'string', enum: ["auto","top","top-left","top-right","left","right","center","bottom","bottom-left","bottom-right"], description: 'auto (the default) lets Halo find open space for each reply. top is under the bar. The others pin replies to that part of the screen.' },
      at: { ...COORD, description: '[x, y] in screenshot pixels for the reply\'s top-left corner, for an exact spot. Overrides where. Pick an open area (use find_space if unsure).' },
      size: { type: 'string', enum: ['small', 'medium', 'large', 'huge'] },
      font: { type: 'string', enum: ["default","handwriting","modern","technical","mono","editorial"] },
      stay_seconds: { type: 'number', description: 'How long a reply stays after it is written. 0 keeps it until the next request. Leave out for "long enough to read".' },
      just_this_reply: { type: 'boolean', description: 'true: apply to the reply you are about to give only, then go back to the saved style.' },
    }),
  },
  {
    name: 'find_space',
    description: 'Look at the screen and return its emptiest rectangles (desktop background, blank margins), biggest first, in screenshot pixels. Use it before writing or drawing something sizeable when you are not sure where there is room, so you do not cover what the user is looking at.',
    input_schema: obj({ min_width: { type: 'integer' }, min_height: { type: 'integer' } }),
  },
  {
    name: 'snapshot',
    description: 'Save a picture of the screen (or one part of it) to show the user later. Take one whenever you pass something you will want to point back to when you explain: a chart at each timeframe, a setting before you change it, each step of a process, an error message, a before and an after. Take them as you go without being asked; they cost nothing to keep. Your own overlays are not in the picture.',
    input_schema: obj({ name: { type: 'string', description: 'A short name to refer to it by, e.g. "btc 1h chart"' }, caption: { type: 'string', description: 'One line on what it shows and why it matters' }, region: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4, description: '[x0, y0, x1, y1] in screenshot pixels to keep just that part. Leave out for the whole screen.' } }, ['name']),
  },
  {
    name: 'showcase',
    description: 'Show saved snapshots to the user as a slideshow in a glass panel: one picture at a time with a caption, with arrows and dots to move through them. Use it to walk them through what you found or did ("here is the 1 hour chart, here is where it turned"). Give each slide a caption that says what to look at. Call with no slides to list the snapshots you have.',
    input_schema: obj({ title: { type: 'string' }, slides: { type: 'array', items: { type: 'object', properties: { snapshot: { type: 'string', description: 'The name of a snapshot' }, caption: { type: 'string', description: 'What to notice in this one. Leave out to use the caption it was saved with.' } }, required: ['snapshot'] } }, at: COORD, autoplay_seconds: { type: 'number', description: 'Move to the next slide by itself every this many seconds. Leave out to let the user click through.' } }),
  },
  {
    name: 'saved_cards',
    description: 'Keep cards for later and bring them back. save: store the card that is on screen under a name ("save this as Monday plan"). show: put a saved card back on the screen ("put up my Monday plan"). list: what is saved. delete: remove one. Saved cards are files on the user\'s PC and last between sessions.',
    input_schema: obj({ action: { type: 'string', enum: ['save', 'show', 'list', 'delete'] }, name: { type: 'string', description: 'The name to save under or look up' }, id: { type: 'string', description: 'save: the id of the card to save, if several are up' } }, ['action']),
  },
  ...memory.TOOLS,
];

// The computer-use members, described for the Claude Code brain (the API brain has them built in).
const COMPUTER_TOOLS = [
  { name: 'screenshot', description: 'Capture the user\'s display and return it as an image.', input_schema: obj({}) },
  { name: 'zoom', description: 'Return one region of the display at full resolution, to read small text. Coordinates you give afterwards are still in full-screenshot pixels.', input_schema: obj({ region: { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4, description: '[x0, y0, x1, y1]' } }, ['region']) },
  ...['left_click', 'right_click', 'middle_click', 'double_click', 'triple_click'].map((name) => ({
    name, description: `${name.replace('_', ' ')} at a point, or at the current cursor position when coordinate is omitted.`,
    input_schema: obj({ coordinate: COORD, text: MODS }),
  })),
  { name: 'left_click_drag', description: 'Press at start_coordinate, drag to coordinate, release.', input_schema: obj({ start_coordinate: COORD, coordinate: COORD, text: MODS }, ['start_coordinate', 'coordinate']) },
  { name: 'mouse_move', description: 'Move the cursor without clicking, for example to hover.', input_schema: obj({ coordinate: COORD }, ['coordinate']) },
  { name: 'left_mouse_down', description: 'Press the left button at the current cursor position.', input_schema: obj({}) },
  { name: 'left_mouse_up', description: 'Release the left button.', input_schema: obj({}) },
  { name: 'cursor_position', description: 'Report the cursor position in screenshot pixels.', input_schema: obj({}) },
  { name: 'scroll', description: 'Scroll the wheel at a point.', input_schema: obj({ coordinate: COORD, scroll_direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, scroll_amount: { type: 'integer', description: 'wheel clicks' }, text: MODS }, ['scroll_direction', 'scroll_amount']) },
  { name: 'type', description: 'Type literal text at the keyboard focus.', input_schema: obj({ text: { type: 'string' } }, ['text']) },
  { name: 'key', description: 'Press a key or +-joined combination such as "Return", "ctrl+s", "alt+Tab", "super".', input_schema: obj({ text: { type: 'string' }, repeat: { type: 'integer', minimum: 1, maximum: 100 } }, ['text']) },
  { name: 'hold_key', description: 'Hold a key or combination down for a number of seconds.', input_schema: obj({ text: { type: 'string' }, duration: { type: 'number' } }, ['text', 'duration']) },
  { name: 'wait', description: 'Pause, for example while an application loads.', input_schema: obj({ duration: { type: 'number', description: 'seconds' } }, ['duration']) },
];

const ACTS_ON_SCREEN = new Set(['left_click', 'right_click', 'middle_click', 'double_click', 'triple_click', 'left_click_drag', 'mouse_move', 'left_mouse_down', 'left_mouse_up', 'scroll', 'type', 'key', 'hold_key', 'wait']);
const SETTLE_MS = 450;

const mods = (s) => (s ? String(s).split('+').map((m) => m.trim()).filter(Boolean) : []);
function point(c, what = 'coordinate') {
  if (!Array.isArray(c) || c.length !== 2 || !c.every(Number.isFinite)) throw new Error(`${what} must be [x, y]`);
  if (!scr.inBounds(c)) {
    const g = scr.geometry();
    throw new Error(`${what} [${c}] is outside the ${g.shotW}x${g.shotH} screenshot`);
  }
  return scr.shotToPhys(c);
}

function describe(name, inp) {
  switch (name) {
    case 'screenshot': return 'Looking at the screen';
    case 'zoom': return 'Looking closer';
    case 'left_click': return 'Clicking';
    case 'right_click': return 'Right-clicking';
    case 'middle_click': return 'Middle-clicking';
    case 'double_click': return 'Double-clicking';
    case 'triple_click': return 'Triple-clicking';
    case 'left_click_drag': return 'Dragging';
    case 'mouse_move': return 'Moving the pointer';
    case 'scroll': return `Scrolling ${inp.scroll_direction || ''}`.trim();
    case 'type': return `Typing "${String(inp.text || '').slice(0, 40)}${String(inp.text || '').length > 40 ? '…' : ''}"`;
    case 'key': return `Pressing ${inp.text}`;
    case 'hold_key': return `Holding ${inp.text}`;
    case 'wait': return 'Waiting';
    case 'draw': return 'Drawing on screen';
    case 'snapshot': return 'Saving a picture of this';
    case 'showcase': return 'Putting the pictures up';
    case 'saved_cards': return 'Looking in saved cards';
    case 'clear_drawings': return 'Clearing drawings';
    case 'confirm_action': return 'Asking you to confirm';
    case 'reply_style': return 'Changing how I write';
    case 'find_space': return 'Looking for open space';
    case 'remember': return 'Remembering that';
    case 'recall': return 'Checking my memory';
    case 'forget': return 'Forgetting that';
    default: return name;
  }
}

function shapesToDip(shapes) {
  const p = (c) => (Array.isArray(c) && c.length === 2 ? scr.shotToDip(c) : null);
  return (shapes || []).map((s) => {
    const o = { type: s.type, text: s.text, label: s.label, color: s.color, font: s.font, bullet: !!s.bullet, pin: !!s.pin, rotate: s.rotate, style: s.style, width: s.width, fill: s.fill, background: s.background, textColor: s.text_color, opacity: s.opacity, seconds: s.seconds, timer: s.type === 'timer' ? (s.mode || 'countdown') : undefined, closed: !!s.closed, smooth: !!s.smooth, pen: s.pen, bend: s.bend, wavy: !!s.wavy, loops: s.loops, side: s.side, d: s.d, paths: s.paths, box: s.box };
    if (typeof s.size === 'number') o.size = scr.shotLenToDip(s.size); else if (s.size) o.size = s.size;
    if (s.max_width) o.maxWidth = scr.shotLenToDip(s.max_width);
    if (s.type === 'card') { o.title = s.title; o.id = s.id; o.lines = Array.isArray(s.lines) ? s.lines.slice(0, 40).map(String) : String(s.text || '').split('\n'); }
    if (s.center) o.center = p(s.center);
    if (s.radius != null) o.radius = scr.shotLenToDip(s.radius);
    if (Array.isArray(s.region) && s.region.length === 4) o.region = [...scr.shotToDip([s.region[0], s.region[1]]), ...scr.shotToDip([s.region[2], s.region[3]])];
    if (s.from) o.from = p(s.from);
    if (s.to) o.to = p(s.to);
    if (s.at) o.at = p(s.at);
    if (Array.isArray(s.points)) o.points = s.points.map(p).filter(Boolean);
    return o;
  });
}

/**
 * Run one action.
 * ctx: { signal, autoShot, overlay(msg), confirm(summary) -> Promise<boolean>, activity(label) }
 * Returns { content: [blocks], isError }.
 */
async function execute(name, inp, ctx) {
  inp = inp || {};
  try {
    if (ctx.signal && ctx.signal.aborted) throw new Error('Interrupted: the user took back control. Stop acting and wait for them.');
    ctx.activity && ctx.activity(describe(name, inp), name);
    const content = [];

    switch (name) {
      case 'screenshot': {
        const s = await scr.screenshot();
        return { content: [s.block] };
      }
      case 'zoom': {
        if (!Array.isArray(inp.region) || inp.region.length !== 4) throw new Error('region must be [x0, y0, x1, y1]');
        return { content: [(await scr.zoom(inp.region)).block] };
      }
      case 'cursor_position': {
        const [x, y] = scr.physToShot(input.cursor());
        return { content: [text(`X=${x}, Y=${y}`)] };
      }
      case 'left_click': case 'right_click': case 'middle_click': case 'double_click': case 'triple_click': {
        const button = name === 'right_click' ? 'right' : name === 'middle_click' ? 'middle' : 'left';
        const count = name === 'double_click' ? 2 : name === 'triple_click' ? 3 : 1;
        const p = inp.coordinate ? point(inp.coordinate) : [null, null];
        if (inp.coordinate) ctx.overlay({ op: 'ripple', at: scr.shotToDip(inp.coordinate) });
        await input.click(p[0], p[1], { button, count, modifiers: mods(inp.text) });
        break;
      }
      case 'left_click_drag': {
        const a = point(inp.start_coordinate, 'start_coordinate'), b = point(inp.coordinate);
        await input.drag(a[0], a[1], b[0], b[1], { modifiers: mods(inp.text) });
        break;
      }
      case 'mouse_move': { const p = point(inp.coordinate); await input.move(p[0], p[1]); break; }
      case 'left_mouse_down': await input.mouseDown(); break;
      case 'left_mouse_up': await input.mouseUp(); break;
      case 'scroll': {
        if (inp.coordinate) { const p = point(inp.coordinate); await input.move(p[0], p[1]); }
        await input.scroll(inp.scroll_direction, Math.max(1, Math.min(50, inp.scroll_amount || 3)), { modifiers: mods(inp.text) });
        break;
      }
      case 'type': await input.type(inp.text || ''); break;
      case 'key': {
        const esc = /\besc(ape)?\b/i.test(String(inp.text || ''));
        if (esc && ctx.ownEscape) ctx.ownEscape(true);
        try { await input.key(inp.text, Math.max(1, Math.min(100, inp.repeat || 1))); } finally { if (esc && ctx.ownEscape) { await input.sleep(60); ctx.ownEscape(false); } }
        break;
      }
      case 'hold_key': await input.holdKey(inp.text, Math.min(30, inp.duration || 1)); break;
      case 'wait': await input.sleep(Math.min(30, Math.max(0, inp.duration || 1)) * 1000); break;
      case 'draw': {
        for (const s of inp.shapes || []) if (s && (s.type === 'card' || s.type === 'timer')) lastCards.set(String(s.id || s.title || 'card').toLowerCase(), s);
        ctx.overlay({ op: 'draw', shapes: shapesToDip(inp.shapes), replace: inp.replace !== false, duration: inp.duration || 0 });
        const cards = (inp.shapes || []).filter((s) => s && (s.type === 'card' || s.type === 'timer')).length;
        return { content: [text(cards ? 'The card is on the user\'s screen now. It stays up across requests until you call clear_drawings or draw a card with the same id again. It does not appear in your screenshots.' : 'Drawn. The user can see it now; it does not appear in your screenshots.')] };
      }
      case 'snapshot': {
        const dir = path.join(memory.where(), 'snapshots');
        fs.mkdirSync(dir, { recursive: true });
        const name = snapSlug(inp.name);
        if (!name) throw new Error('Give the snapshot a name');
        const shot = await scr.screenshot();
        let img = shot.image;
        if (Array.isArray(inp.region) && inp.region.length === 4) {
          const [x0, y0, x1, y1] = inp.region, s = img.getSize();
          const x = Math.max(0, Math.min(x0, x1)), y = Math.max(0, Math.min(y0, y1));
          const w = Math.min(s.width - x, Math.abs(x1 - x0)), h = Math.min(s.height - y, Math.abs(y1 - y0));
          if (w > 8 && h > 8) img = img.crop({ x: Math.round(x), y: Math.round(y), width: Math.round(w), height: Math.round(h) });
        }
        fs.writeFileSync(path.join(dir, name + '.jpg'), img.toJPEG(86));
        fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify({ name, caption: String(inp.caption || ''), at: new Date().toISOString() }));
        return { content: [text(`Saved the snapshot "${name}". Show it later with showcase.`)] };
      }
      case 'showcase': {
        const dir = path.join(memory.where(), 'snapshots');
        const have = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.jpg')).map((f) => f.slice(0, -4)) : [];
        if (!inp.slides || !inp.slides.length) return { content: [text(have.length ? 'Snapshots you have: ' + have.join(', ') : 'There are no snapshots yet. Take some with snapshot first.')] };
        const slides = [], missing = [];
        for (const sl of inp.slides.slice(0, 20)) {
          const name = snapSlug(sl.snapshot), file = path.join(dir, name + '.jpg');
          if (!fs.existsSync(file)) { missing.push(sl.snapshot); continue; }
          let saved = {}; try { saved = JSON.parse(fs.readFileSync(path.join(dir, name + '.json'), 'utf8')); } catch {}
          slides.push({ src: 'data:image/jpeg;base64,' + fs.readFileSync(file).toString('base64'), caption: String(sl.caption || saved.caption || '') });
        }
        if (!slides.length) return { content: [text(`None of those snapshots exist. You have: ${have.join(', ') || 'none'}.`)] };
        const shape = { type: 'showcase', id: 'showcase', title: inp.title || 'Showcase', slides, autoplay: inp.autoplay_seconds || 0 };
        if (inp.at) shape.at = scr.shotToDip(inp.at);
        ctx.overlay({ op: 'draw', shapes: [shape], replace: false, duration: 0 });
        return { content: [text(`The slideshow is up with ${slides.length} slide${slides.length === 1 ? '' : 's'}; the user clicks through it.${missing.length ? ' Not found: ' + missing.join(', ') + '.' : ''} Keep your reply to a line; the captions do the explaining.`)] };
      }
      case 'saved_cards': {
        const dir = path.join(memory.where(), 'cards');
        fs.mkdirSync(dir, { recursive: true });
        const slug = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
        const names = () => fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
        if (inp.action === 'list') return { content: [text(names().length ? 'Saved cards: ' + names().join(', ') : 'No cards are saved yet.')] };
        const name = slug(inp.name);
        if (!name) throw new Error('Give the card a name');
        const file = path.join(dir, name + '.json');
        if (inp.action === 'save') {
          const id = String(inp.id || '').toLowerCase();
          const spec = lastCards.get(id) || (lastCards.size ? [...lastCards.values()].pop() : null);
          if (!spec) return { content: [text('There is no card to save. Draw the card first, then save it.')] };
          fs.writeFileSync(file, JSON.stringify(spec, null, 2));
          return { content: [text(`Saved as "${name}". Bring it back any time with action "show".`)] };
        }
        if (!fs.existsSync(file)) return { content: [text(`No saved card called "${name}". Saved cards: ${names().join(', ') || 'none'}.`)] };
        if (inp.action === 'delete') { fs.unlinkSync(file); return { content: [text(`Deleted "${name}".`)] }; }
        const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
        lastCards.set(String(spec.id || spec.title || 'card').toLowerCase(), spec);
        ctx.overlay({ op: 'draw', shapes: shapesToDip([spec]), replace: false, duration: 0 });
        return { content: [text(`"${name}" is on the screen: ${JSON.stringify({ title: spec.title, lines: spec.lines })}`)] };
      }
      case 'clear_drawings': ctx.overlay({ op: 'clear' }); return { content: [text('Cleared.')] };
      case 'confirm_action': {
        const ok = await ctx.confirm(String(inp.summary || 'Continue?'));
        return { content: [text(ok ? 'approved' : 'denied: do not take this step. Tell the user it was not done.')] };
      }
      case 'reply_style': {
        const done = await ctx.replyStyle(inp);
        return { content: [text(done ? `Done: ${done}. It applies to the reply you give now${inp.just_this_reply ? ' only' : ' and from now on'}.` : 'Nothing to change: give at least one of where, at, size, font, stay_seconds.')] };
      }
      case 'find_space': {
        const shot = await scr.screenshot();
        const areas = space.freeAreas(shot.image, { count: 4, minW: inp.min_width || 0, minH: inp.min_height || 0 });
        if (!areas.length) return { content: [text('The screen is full: there is no sizeable empty area. Use a corner, keep it small, or ask the user where they want it.')] };
        return { content: [text('Emptiest areas, biggest first, as [x0, y0, x1, y1] in screenshot pixels:\n' + areas.map((r, i) => `${i + 1}. [${r.x0}, ${r.y0}, ${r.x1}, ${r.y1}]  (${r.x1 - r.x0} wide, ${r.y1 - r.y0} tall)`).join('\n'))] };
      }
      case 'remember': case 'recall': case 'forget': return { content: [text(memory.runTool(name, inp))] };
      default: throw new Error(`Unknown action "${name}"`);
    }

    content.push(text('OK'));
    if (ACTS_ON_SCREEN.has(name)) {
      if (name !== 'wait') await input.sleep(SETTLE_MS);
      input.syncCursor();
      if (ctx.autoShot) content.push((await scr.screenshot()).block);
    }
    return { content };
  } catch (err) {
    return { content: [text(String(err && err.message ? err.message : err))], isError: true };
  }
}

module.exports = { execute, describe, EXTRA_TOOLS, COMPUTER_TOOLS, ACTS_ON_SCREEN };
