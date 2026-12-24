// Speech-to-text, fully on this PC: Whisper through transformers.js, on the GPU when WebGPU is available.
import { pipeline, env } from '../node_modules/@huggingface/transformers/dist/transformers.min.js';

env.allowLocalModels = false;
env.backends.onnx.wasm.wasmPaths = new URL('../node_modules/onnxruntime-web/dist/', import.meta.url).href;

const FALLBACK_MODEL = 'onnx-community/whisper-base';
let transcriber = null;
let info = { model: '', device: '', language: 'english' };

async function load(model, language) {
  const files = new Map();
  // Already on disk from an earlier run? Then this is a load, not a download.
  let cached = false;
  try { cached = (await (await caches.open('transformers-cache')).keys()).some((r) => r.url.includes(model)); } catch {}
  const progress_callback = (p) => {
    if (p.status === 'progress' && p.total) {
      files.set(p.file, [p.loaded, p.total]);
      let loaded = 0, total = 0;
      for (const [l, t] of files.values()) { loaded += l; total += t; }
      postMessage({ type: 'progress', loaded, total, cached });
    }
  };
  const attempts = [
    { model, device: 'webgpu', dtype: { encoder_model: 'fp16', decoder_model_merged: 'q4' } },
    { model, device: 'webgpu', dtype: 'fp32' },
    { model: FALLBACK_MODEL, device: 'wasm', dtype: 'q8' },
  ];
  let lastErr = null;
  for (const a of attempts) {
    try {
      transcriber = await pipeline('automatic-speech-recognition', a.model, { device: a.device, dtype: a.dtype, progress_callback });
      info = { model: a.model, device: a.device, language };
      // One short warm-up so the first real utterance is not slow.
      await transcriber(new Float32Array(16000), options());
      postMessage({ type: 'ready', ...info });
      return;
    } catch (err) {
      lastErr = err;
      postMessage({ type: 'note', text: `${a.model} on ${a.device} did not load (${String(err.message || err).slice(0, 140)}); trying the next option.` });
    }
  }
  postMessage({ type: 'failed', text: String(lastErr && lastErr.message ? lastErr.message : lastErr) });
}

function options() {
  const o = { chunk_length_s: 30, return_timestamps: false };
  if (!/\.en$/.test(info.model) && info.language) { o.language = info.language; o.task = 'transcribe'; }
  return o;
}

onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'load') return load(m.model, m.language);
  if (m.type === 'transcribe') {
    try {
      if (!transcriber) throw new Error('Speech recognition is not loaded yet');
      const t0 = performance.now();
      const out = await transcriber(m.audio, options());
      postMessage({ type: 'result', id: m.id, text: (out.text || '').trim(), ms: Math.round(performance.now() - t0) });
    } catch (err) {
      postMessage({ type: 'result', id: m.id, text: '', error: String(err.message || err) });
    }
  }
};
