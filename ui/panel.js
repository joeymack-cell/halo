// The bar: a text box, a microphone, and a close button. Replies are written on the screen by the overlay.
const $ = (id) => document.getElementById(id);
const api = window.halo;
const PLACEHOLDER = 'Control computer';
let cfg = null;
let running = false;

function hint(text, ms = 0) {
  $('input').placeholder = text || PLACEHOLDER;
  clearTimeout(hint.t);
  if (ms) hint.t = setTimeout(() => { $('input').placeholder = PLACEHOLDER; }, ms);
}

function applyConfig(state) {
  cfg = state.cfg;
  if (state.fontStack) document.documentElement.style.setProperty('--font', state.fontStack);
  document.title = cfg.name;
  voice.sync();
}

// ---------- typing ----------
$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    const text = $('input').value.trim();
    if (!text) return;
    $('input').value = '';
    api.send('user-text', { text, source: 'typed' });
  }
  if (e.key === 'Escape') { if (running) api.send('stop'); else api.send('hide'); }
});
// The X quits Halo completely: it lets go of the mouse and keyboard and exits. (Escape only hides the bar.)
$('close').onclick = () => { speech.stop(); api.send('quit'); };

// ---------- confirmations ----------
let confirmId = null;
function answer(ok) {
  if (confirmId == null) return;
  api.send('confirm-reply', { id: confirmId, ok });
  confirmId = null;
  $('confirm').hidden = true;
}
$('confirmYes').onclick = () => answer(true);
$('confirmNo').onclick = () => answer(false);

// ---------- speaking ----------
const speech = {
  speaking: false,
  say(text) {
    speechSynthesis.cancel();
    const clean = String(text).replace(/```[\s\S]*?```/g, ' ').replace(/[*_`#>]/g, '').replace(/\[(.*?)\]\(.*?\)/g, '$1').trim();
    if (!clean) return;
    const u = new SpeechSynthesisUtterance(clean.slice(0, 900));
    const v = cfg.voice && speechSynthesis.getVoices().find((x) => x.name === cfg.voice);
    if (v) u.voice = v;
    u.rate = 1.08;
    u.onstart = () => { speech.speaking = true; api.send('tts-state', true); };
    const done = () => setTimeout(() => { speech.speaking = false; api.send('tts-state', false); }, 300);
    u.onend = done; u.onerror = done;
    speechSynthesis.speak(u);
  },
  stop() { speechSynthesis.cancel(); speech.speaking = false; },
};

// ---------- listening ----------
const FRAME_MS = 32;
const voice = {
  ctx: null, stream: null, open: false, oneShot: false,
  capturing: false, frames: [], pre: [], run: 0, silence: 0, noise: 0.004, idleMs: 0,
  worker: null, ready: false, loading: false, nextId: 1, waiting: new Map(), inFlight: 0,
  pending: [], pendingMode: null, sendTimer: null, lastSpeechAt: 0,

  // Keep the mic matching the chosen mode: always open in open-mic mode, closed otherwise until asked.
  sync() {
    if (!cfg) return;
    if (cfg.micMode === 'open' && !this.open) this.start(false);
    if (cfg.micMode !== 'open' && this.open && !this.oneShot) this.stopMic();
    const muted = cfg.micMode === 'off';
    $('mic').classList.toggle('muted', muted);
    $('mic').title = cfg.micMode === 'push' ? 'Talk' : muted ? 'Unmute microphone' : 'Mute microphone';
    $('mic').setAttribute('aria-label', $('mic').title);
  },

  loadModel() {
    if (this.worker) return;
    this.loading = true;
    this.worker = new Worker('stt-worker.js', { type: 'module' });
    this.worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') hint(m.cached ? 'Loading speech recognition…' : `Downloading speech model, ${Math.round((m.loaded / m.total) * 100)}% (one time)`);
      else if (m.type === 'note') { console.warn(m.text); api.send('stt-status', { note: m.text }); }
      else if (m.type === 'ready') {
        this.ready = true; this.loading = false;
        hint(`Speech ready on ${m.device === 'webgpu' ? 'your GPU' : 'CPU'}`, 2500);
        api.send('stt-status', { ready: true, model: m.model, device: m.device });
      } else if (m.type === 'failed') {
        this.loading = false;
        hint('Speech recognition could not load', 6000);
        api.send('stt-status', { ready: false, error: `Speech recognition could not load: ${m.text}` });
      } else if (m.type === 'result') {
        const cb = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        if (cb) cb(m);
      }
    };
    this.worker.onerror = (e) => { this.loading = false; api.send('stt-status', { ready: false, error: `Speech recognition failed to start: ${e.message || 'worker error'}` }); };
    hint('Loading speech recognition…');
    this.worker.postMessage({ type: 'load', model: cfg.sttModel, language: cfg.language });
  },

  transcribe(audio) {
    return new Promise((resolve) => {
      const id = this.nextId++;
      this.waiting.set(id, resolve);
      this.worker.postMessage({ type: 'transcribe', id, audio }, [audio.buffer]);
    });
  },

  async start(oneShot) {
    if (cfg.micMode === 'off' && !oneShot) return;
    this.loadModel();
    this.oneShot = oneShot;
    if (!this.open) {
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      } catch (err) {
        api.send('stt-status', { ready: false, error: `The microphone is not available: ${err.message}` });
        return;
      }
      this.ctx = new AudioContext({ sampleRate: 16000 });
      await this.ctx.audioWorklet.addModule('mic-worklet.js');
      const src = this.ctx.createMediaStreamSource(this.stream);
      const node = new AudioWorkletNode(this.ctx, 'mic-frames');
      node.port.onmessage = (e) => this.onFrame(e.data);
      src.connect(node);
      this.open = true;
    }
    this.reset();
    this.paint();
    if (oneShot && this.ready) hint('Listening…');
  },

  stopMic() {
    if (!this.open) return;
    this.open = false; this.oneShot = false;
    try { this.stream.getTracks().forEach((t) => t.stop()); } catch {}
    try { this.ctx.close(); } catch {}
    this.ctx = null; this.stream = null;
    this.reset();
    this.paint();
    if ($('input').placeholder === 'Listening…') hint('');
  },

  reset() { this.capturing = false; this.frames = []; this.pre = []; this.run = 0; this.silence = 0; this.idleMs = 0; },

  paint() {
    $('mic').classList.toggle('on', this.open);
    $('mic').classList.toggle('busy', this.inFlight > 0);
    $('mic').setAttribute('aria-pressed', String(this.open));
    document.body.classList.toggle('listening', this.open && !running);
    if (!this.open) $('level').style.transform = 'scaleX(0)';
  },

  onFrame(frame) {
    if (!this.open) return;
    if (speech.speaking) { this.reset(); $('level').style.transform = 'scaleX(0)'; return; } // do not listen to our own voice
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    const rms = Math.sqrt(sum / frame.length);
    $('level').style.transform = `scaleX(${Math.min(1, rms * 7)})`;
    const on = Math.max(0.014, this.noise * 3.5), off = Math.max(0.009, this.noise * 2.2);

    if (!this.capturing) {
      this.pre.push(frame);
      if (this.pre.length > 12) this.pre.shift();
      if (rms > on) this.run++; else { this.run = 0; this.noise = this.noise * 0.97 + rms * 0.03; }
      if (this.run >= 3) {
        this.capturing = true; this.frames = this.pre.slice(); this.pre = []; this.silence = 0;
        this.lastSpeechAt = performance.now();
        clearTimeout(this.sendTimer); // talking again: whatever was pending is not finished
        api.send('hearing', { text: this.pending.join(' '), speaking: true });
      }
      else if (this.oneShot && (this.idleMs += FRAME_MS) > 7000) this.stopMic(); // nothing said
      return;
    }
    this.frames.push(frame);
    if (rms >= off) this.lastSpeechAt = performance.now();
    this.silence = rms < off ? this.silence + FRAME_MS : 0;
    // A short gap only closes off a piece to transcribe; it does not end the request.
    if (this.silence >= (cfg.pauseMs || 1200) || this.frames.length * FRAME_MS >= 28000) this.finish();
  },

  // End the current utterance now (also what a second press of the talk hotkey does).
  finish() {
    const frames = this.frames;
    const wasOneShot = this.oneShot;
    const spokenMs = frames.length * FRAME_MS - this.silence;
    this.reset();
    if (wasOneShot) this.stopMic();
    if (spokenMs < 300) return;
    if (!this.ready) return; // still loading the speech model: nothing can be transcribed yet
    const audio = new Float32Array(frames.length * 512);
    frames.forEach((f, i) => audio.set(f, i * 512));
    this.inFlight++; this.paint();
    this.transcribe(audio).then((r) => {
      this.inFlight--; this.paint();
      if (r.error) { api.send('stt-status', { ready: false, error: `Could not transcribe that: ${r.error}` }); return; }
      const text = r.text.trim();
      if (!text || isNoise(text)) { this.scheduleSend(); if (!this.pending.length) api.send('hearing', { text: '' }); return; }
      // Do not send yet: a pause is not the end of a command. Collect the pieces and send them as one.
      this.pending.push(text);
      api.send('hearing', { text: this.pending.join(' ') });
      this.pendingMode = wasOneShot ? 'push' : this.pendingMode || 'open';
      this.scheduleSend();
    });
  },

  // Active listening: the mic never closes and speech is transcribed piece by piece as you talk,
  // but nothing is acted on until you have really finished. "Finished" means a long silence
  // (longer still if the words trail off), or an end word such as "that's it".
  // The silence is measured from the last moment you were speaking, not from when a piece was transcribed.
  scheduleSend() {
    clearTimeout(this.sendTimer);
    if (!this.pending.length) return;
    const soFar = this.pending.join(' ');
    const ended = endWord(soFar);
    const need = ended ? 0 : unfinished(soFar) ? (cfg.trailingPauseMs || 5000) : (cfg.joinPauseMs || 3000);
    const quiet = performance.now() - this.lastSpeechAt;
    this.sendTimer = setTimeout(() => {
      if (this.capturing || this.inFlight > 0) return this.scheduleSend(); // still talking, or still transcribing
      if (!this.pending.length) return;
      let text = this.pending.join(' ').replace(/\s+/g, ' ').trim();
      const end = endWord(text);
      if (end) text = text.slice(0, text.length - end.length).replace(/[\s,.;:!-]+$/g, '').trim();
      const mode = this.pendingMode || 'open';
      this.pending = []; this.pendingMode = null;
      api.send('hearing', { text: '' });
      if (text) api.send('heard', { text, mode });
    }, Math.max(120, need - quiet));
  },

  toggle() {
    speech.stop();
    // The mic button is a mute switch: muted <-> always listening. (Push-to-talk mode keeps its one-shot behaviour.)
    if (cfg.micMode !== 'push') { api.send('set-config', { micMode: cfg.micMode === 'off' ? 'open' : 'off' }); return; }
    if (this.capturing) return this.finish();
    if (cfg.micMode === 'open') return; // already listening
    if (this.open) this.stopMic(); else this.start(true);
  },
};

// A clear "I'm done" at the end of what was said. Returns the matched words, or ''.
function endWord(t) {
  const s = t.toLowerCase().replace(/[.!?,\s]+$/g, '');
  const list = (cfg.endWords && cfg.endWords.length ? cfg.endWords : ["that's it", 'that is it', "that's all", 'that is all', 'go ahead', 'do it', 'end command', 'over and out']);
  for (const w of list) {
    const k = String(w).toLowerCase();
    if (s === k) return ''; // the whole thing is the phrase: let it through as a command ("go ahead")
    if (s.endsWith(' ' + k) || s.endsWith(',' + k) || s.endsWith('.' + k)) return t.slice(t.toLowerCase().lastIndexOf(k));
  }
  return '';
}

// Does this sound like the speaker stopped mid-thought? Then wait longer for the rest.
function unfinished(t) {
  const s = t.toLowerCase().replace(/[.!?\s]+$/g, '').trim();
  if (/[,;:\-–—]$/.test(s) || /\.\.\.$|…$/.test(t.trim())) return true;
  const w = s.replace(/[^a-z0-9' ]/g, ' ').split(/\s+/).filter(Boolean);
  if (/^(shut ?down|turn off|power off|mute|stop|cancel|wait|hold on|pause|never ?mind|yes|yeah|yep|no|nope|ok|okay|sure|go ahead|do it|continue|undo|thanks|thank you)\b/.test(s) && w.length <= 3) return false; // quick answers act at once
  const name = (cfg.name || '').toLowerCase();
  if (w.length <= 1 || w.every((x) => [name, 'hey', 'ok', 'okay', 'so', 'um', 'uh', 'and'].includes(x))) return true; // only the name or a lead-in so far
  return /^(and|then|to|the|a|an|of|for|with|in|on|at|by|but|or|so|because|that|this|my|your|our|like|is|are|was|from|into|onto|about|if|when|while|also|plus|um|uh|please|can|could|would|go|open)$/.test(w[w.length - 1]);
}

// Whisper invents these on silence or background noise.
function isNoise(t) {
  const s = t.toLowerCase().replace(/[.!?,\s]+$/g, '').trim();
  if (/^[\[(].*[\])]$/.test(s)) return true;
  return ['', 'you', 'thank you', 'thanks for watching', 'thank you for watching', 'bye', 'uh', 'um'].includes(s);
}

$('mic').onclick = () => voice.toggle();

// ---------- events from the main process ----------
api.onEvent((m) => {
  switch (m.type) {
    case 'config': applyConfig(m); break;
    case 'status':
      running = !!m.running;
      document.body.classList.toggle('running', running);
      voice.paint();
      break;
    case 'confirm': confirmId = m.id; $('confirmText').textContent = m.summary; $('confirm').hidden = false; break;
    case 'confirm-done': confirmId = null; $('confirm').hidden = true; break;
    case 'speak': if (cfg.speak) speech.say(m.text); break;
    case 'stop-speaking': speech.stop(); break;
    case 'toggle-listen': voice.toggle(); break;
    case 'focus-input': $('input').focus(); break;
    case 'selftest-voice': {
      const bytes = Uint8Array.from(atob(m.pcm), (c) => c.charCodeAt(0));
      const audio = new Float32Array(bytes.buffer);
      voice.loadModel();
      const begin = () => {
        if (!voice.ready) return voice.loading ? setTimeout(begin, 500) : api.send('selftest-result', { voice: 'speech model did not load' });
        voice.stopMic(); voice.open = true; voice.oneShot = false; voice.reset();
        let i = 0;
        const tick = setInterval(() => {
          if (i * 512 >= audio.length) { clearInterval(tick); voice.open = false; return api.send('selftest-result', { voice: 'played' }); }
          const f = new Float32Array(512); f.set(audio.subarray(i * 512, i * 512 + 512)); i++;
          voice.onFrame(f);
        }, FRAME_MS);
      };
      begin();
      break;
    }
    case 'selftest-stt': {
      const bytes = Uint8Array.from(atob(m.pcm), (c) => c.charCodeAt(0));
      const audio = new Float32Array(bytes.buffer);
      voice.loadModel();
      const wait = () => {
        if (voice.ready) voice.transcribe(audio).then((r) => api.send('selftest-result', { stt: r }));
        else if (!voice.loading) api.send('selftest-result', { stt: { error: 'speech model did not load' } });
        else setTimeout(wait, 500);
      };
      wait();
      break;
    }
  }
});

api.getState().then((s) => { applyConfig(s); api.send('panel-ready'); });
