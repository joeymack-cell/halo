// Brain 1: the Claude API with the native computer-use toolset.
// Credentials come from the environment the SDK already knows about:
// `ant auth login`, or ANTHROPIC_API_KEY. This file never reads or stores a key.
const Anthropic = require('@anthropic-ai/sdk');
const tools = require('./tools');
const scr = require('./screen');
const { systemPrompt } = require('./prompt');

const HALT = 'Not executed: an earlier computer action in this turn failed.';
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

class ApiBrain {
  constructor({ cfg, ctx, emit }) {
    this.cfg = cfg; this.ctx = ctx; this.emit = emit;
    this.messages = [];
    this.client = null;
    this.useFallbacks = true;
  }

  label() { return `Claude API · ${this.cfg().apiModel}`; }
  reset() { this.messages = []; require('./memory').refresh(); }
  dispose() {}

  ensureClient() {
    if (!this.client) this.client = new (Anthropic.Anthropic || Anthropic)();
    return this.client;
  }

  request(signal) {
    const cfg = this.cfg();
    const body = {
      model: cfg.apiModel,
      max_tokens: 16000,
      system: systemPrompt(cfg),
      tools: [{ type: 'computer_toolset_20260801' }, ...tools.EXTRA_TOOLS],
      messages: this.messages,
      thinking: { type: 'adaptive' },
      output_config: { effort: cfg.apiEffort },
      cache_control: { type: 'ephemeral' },
    };
    const client = this.ensureClient();
    // Server-side fallbacks let a safety-classifier refusal be retried on another model.
    const stream = this.useFallbacks
      ? client.beta.messages.stream({ ...body, betas: [FALLBACK_BETA], fallbacks: 'default' }, { signal })
      : client.messages.stream(body, { signal });
    stream.on('text', (delta) => this.emit('delta', delta));
    return stream.finalMessage();
  }

  async send(userText, { signal }) {
    const cfg = this.cfg();
    const shot = await scr.screenshot();
    // Instruction text goes before the image: it improves click accuracy.
    this.messages.push({ role: 'user', content: [{ type: 'text', text: userText }, shot.block] });

    let finalText = '';
    for (let step = 0; step < cfg.maxSteps; step++) {
      let msg;
      try {
        msg = await this.request(signal);
      } catch (err) {
        if (this.useFallbacks && err instanceof Anthropic.BadRequestError && /fallback|beta/i.test(String(err.message))) {
          this.useFallbacks = false; // This account or SDK does not take the fallbacks field; go without.
          step--;
          continue;
        }
        throw friendly(err);
      }
      this.messages.push({ role: 'assistant', content: msg.content });
      const said = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
      if (said) { finalText = said; this.emit('text', said); }

      if (msg.stop_reason === 'refusal') {
        return { text: finalText || 'I can\'t help with that request.' };
      }
      if (msg.stop_reason !== 'tool_use') return { text: finalText };

      const calls = msg.content.filter((b) => b.type === 'tool_use');
      const results = [];
      let failed = false, interrupted = false, sawScreenAction = false;
      for (const call of calls) {
        const base = { type: 'tool_result', tool_use_id: call.id, ...(call.toolset_name ? { toolset_name: call.toolset_name } : {}) };
        if (failed && call.toolset_name === 'computer') { results.push({ ...base, is_error: true, content: HALT }); continue; }
        const r = await tools.execute(call.name, call.input, { ...this.ctx, signal, autoShot: false });
        if (tools.ACTS_ON_SCREEN.has(call.name)) sawScreenAction = true;
        if (r.isError) { if (call.toolset_name === 'computer') failed = true; if (signal.aborted) interrupted = true; }
        results.push({ ...base, content: r.content, ...(r.isError ? { is_error: true } : {}) });
      }
      // Save a round trip: if the batch changed the screen but did not end with a look, attach one.
      const last = calls[calls.length - 1];
      if (!interrupted && sawScreenAction && last.name !== 'screenshot' && !failed) {
        const tail = results[results.length - 1];
        if (Array.isArray(tail.content)) tail.content.push((await scr.screenshot()).block);
      }
      this.messages.push({ role: 'user', content: results });
      if (interrupted || signal.aborted) return { text: finalText, interrupted: true };
    }
    return { text: finalText || `I stopped after ${cfg.maxSteps} steps. Say "continue" if you want me to keep going.` };
  }
}

function friendly(err) {
  if (err && err.name === 'AbortError') return err;
  if (err instanceof Anthropic.APIUserAbortError) { const e = new Error('aborted'); e.name = 'AbortError'; return e; }
  if (err instanceof Anthropic.AuthenticationError || /api[_ ]?key|auth|credential/i.test(String(err && err.message))) {
    return new Error('The Claude API has no working sign-in on this PC. Run "ant auth login" in a terminal (or set ANTHROPIC_API_KEY), restart, and try again. Until then, switch the brain to Claude Code in settings.');
  }
  if (err instanceof Anthropic.RateLimitError) return new Error('The Claude API is rate-limiting this account right now. Try again in a moment.');
  if (err instanceof Anthropic.APIConnectionError) return new Error('Could not reach the Claude API. Check the internet connection.');
  if (err instanceof Anthropic.APIError) return new Error(`Claude API error ${err.status || ''}: ${err.message}`);
  return err;
}

module.exports = { ApiBrain };
