// Settings, kept in the app's user-data folder as config.json.
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const DEFAULTS = {
  name: 'Halo',            // What the assistant is called (also its wake word).
  brain: 'claude-code',        // 'claude-code' (your Claude Code login) or 'api' (Claude API).
  apiModel: 'claude-opus-5-6',
  apiEffort: 'low',            // low | medium | high. Lower is faster.
  ccModel: 'claude-opus-5-6',           // Model alias or id passed to the claude CLI. '' = your CLI default.
  ccPath: '',                  // Full path to claude.exe. '' = find it on PATH.
  displayId: null,             // Which monitor it sees and controls. null = primary.
  shotLongEdge: 1920,          // Screenshots are scaled so their long edge is at most this.
  micMode: 'open',             // 'open' (always listening) | 'push' (hotkey, stops when you stop talking) | 'off'.
  wakeWords: [],       // Extra names that count as addressing it in open-mic mode.
  commandsNeedNoWakeWord: true, // Open mic: instructions and screen questions count as spoken to it.
  openMicThreshold: 3,         // Open mic: evidence needed to act. Lower = more eager, higher = stricter.
  alwaysWords: [],             // Open mic: words that push a sentence toward being for the assistant.
  ignoreWords: [],             // Open mic: words that mean a sentence is never for the assistant.
  // Voice is active listening: the mic stays open and speech is transcribed as you talk, but a
  // request only counts as finished after a long silence or an end word.
  pauseMs: 1200,               // A gap this long closes off a piece to transcribe. It does NOT end the request.
  joinPauseMs: 3000,           // Silence, counted from your last word, after which a finished-sounding request is acted on.
  trailingPauseMs: 5000,       // The same, when your words trail off ("open Chrome and…") or you have only said its name.
  endWords: ["that's it", "that's all", 'go ahead', 'do it', 'end command'], // Said at the end, these finish a request at once.
  modelDefault: 2,             // Internal: marks that the saved model was chosen after Opus 5.6 became the default.
  voiceTiming: 2,              // Internal: marks which generation of the timings above was saved.
  followUpSeconds: 20,        // In open-mic mode, replies within this window need no wake word.
  drawStyle: 'hand',           // How marks and notes look: 'hand' (natural, handwritten) or 'clean' (exact, boxed labels).
  replyAt: null,               // An exact [x, y] in screenshot pixels for replies; overrides replyPlace. Halo sets this when you say "over here".
  replySize: 'medium',         // small | medium | large | huge
  replyFont: '',               // '' = the app font, or handwriting | modern | technical | mono | editorial
  replySeconds: null,          // How long a reply stays. null = long enough to read, 0 = until the next request.
  replyAuto: 1,                // Internal: marks that "auto" placement has been offered once.
  replyPlace: 'auto',          // Where replies are written: auto (finds open space) | top | top-left | top-right | left | right | center | bottom | bottom-left | bottom-right.
  writeSpeed: 34,              // Characters per second for everything Halo writes on screen. Lower = slower.
  font: 'Modern',              // Look of everything Halo writes: Modern | Windows | Technical | Mono | Editorial | Handwritten.
  speak: false,                // Read replies aloud. Off: replies are only written on the screen.
  voice: '',                   // Windows voice name. '' = default.
  sttModel: 'onnx-community/whisper-large-v3-turbo',
  language: 'english',
  visibleInRecordings: true,   // false = panel and drawings are hidden from all screen capture.
  memoryDir: '',               // Where long-term memory is kept. '' = the memory folder next to the app.
  takeoverCm: 4,               // Move the mouse this far (about, in centimetres on screen) to take over from Halo. 0 = never; use Escape.
  maxSteps: 40,                // Safety cap on actions per request.
  hotkeys: {
    panel: 'Control+Alt+F',
    talk: 'Control+Alt+V',
    stop: 'Control+Alt+X',
    clear: 'Control+Alt+C',
  },
};

let cache = null;
const file = () => path.join(app.getPath('userData'), 'config.json');

function load() {
  if (cache) return cache;
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch {}
  // Earlier versions saved 'sonnet' as the model without it being chosen; move those to Opus 5.6 once.
  if (saved.modelDefault !== DEFAULTS.modelDefault) { delete saved.ccModel; delete saved.apiModel; saved.modelDefault = DEFAULTS.modelDefault; }
  // Replies used to always sit under the bar; move that old default to "auto" once.
  if (saved.replyAuto !== DEFAULTS.replyAuto) { if (!saved.replyPlace || saved.replyPlace === 'top') saved.replyPlace = 'auto'; saved.replyAuto = DEFAULTS.replyAuto; }
  // "Claude" used to be a second name for Halo, which made "open up Claude" sound like calling it.
  if (Array.isArray(saved.wakeWords) && saved.wakeWords.length === 1 && saved.wakeWords[0] === 'claude') delete saved.wakeWords;
  // Timings saved by an earlier version were much shorter and meant something else; use the new ones.
  if (saved.voiceTiming !== DEFAULTS.voiceTiming) { delete saved.pauseMs; delete saved.joinPauseMs; delete saved.trailingPauseMs; saved.voiceTiming = DEFAULTS.voiceTiming; }
  cache = { ...DEFAULTS, ...saved, hotkeys: { ...DEFAULTS.hotkeys, ...(saved.hotkeys || {}) } };
  return cache;
}

function save(patch) {
  const next = { ...load(), ...patch };
  if (patch.hotkeys) next.hotkeys = { ...load().hotkeys, ...patch.hotkeys };
  cache = next;
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(next, null, 2));
  return next;
}

module.exports = { load, save, file, DEFAULTS };
