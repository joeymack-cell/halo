// One implementation of every action, shared by both brains.
// Names and inputs follow Claude's computer-use toolset, plus draw / clear_drawings / confirm_action.
const memory = require('./memory');
const input = require('./input');
const scr = require('./screen');
const space = require('./space');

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
        type: { type: 'string', enum: ['writing', 'card', 'svg', 'curve', 'circle', 'box', 'highlight', 'arrow', 'line', 'path', 'text'], description: 'writing: free words anywhere, no box. card: a titled panel of rows. svg: a picture made of SVG paths (a boat, a flower, a diagram, anything). curve: a flowing line through points. circle, box, highlight, arrow, line, path: marks.' },
        size: { description: 'writing: "small", "medium", "large", "huge", or a number of screenshot pixels for the letter height', anyOf: [{ type: 'string' }, { type: 'number' }] },
        font: { type: 'string', enum: ["default","handwriting","modern","technical","mono","editorial"], description: 'writing: which lettering. Leave out to match the drawing style.' },
        bullet: { type: 'boolean', description: 'writing: put a bullet dot before it' },
        pin: { type: 'boolean', description: 'writing: keep it up across requests until cleared' },
        rotate: { type: 'number', description: 'writing: tilt in degrees, -45 to 45' },
        max_width: { type: 'integer', description: 'writing: wrap at this many screenshot pixels' },
        style: { type: 'string', enum: ['hand', 'clean'], description: 'hand: natural, slightly imperfect strokes and handwritten labels. clean: exact geometry. Leave out to use the user\'s default.' },
        width: { type: 'number', description: 'stroke thickness in pixels (default 4)' },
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
    const o = { type: s.type, text: s.text, label: s.label, color: s.color, font: s.font, bullet: !!s.bullet, pin: !!s.pin, rotate: s.rotate, style: s.style, width: s.width, fill: s.fill, closed: !!s.closed, smooth: !!s.smooth, d: s.d, paths: s.paths, box: s.box };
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
        ctx.overlay({ op: 'draw', shapes: shapesToDip(inp.shapes), replace: inp.replace !== false, duration: inp.duration || 0 });
        const cards = (inp.shapes || []).filter((s) => s && s.type === 'card').length;
        return { content: [text(cards ? 'The card is on the user\'s screen now. It stays up across requests until you call clear_drawings or draw a card with the same id again. It does not appear in your screenshots.' : 'Drawn. The user can see it now; it does not appear in your screenshots.')] };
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
