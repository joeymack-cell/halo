// Brain 2: your existing Claude Code login.
// Runs the `claude` CLI headless with every built-in tool switched off and one MCP server
// (mcp-server.js) that forwards screen actions back into this app.
const { spawn, execFileSync } = require('child_process');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { app } = require('electron');
const tools = require('./tools');
const scr = require('./screen');
const { systemPrompt } = require('./prompt');

const SERVER = 'halo';

function findClaude(cfg) {
  if (cfg.ccPath && fs.existsSync(cfg.ccPath)) return cfg.ccPath;
  try {
    const out = execFileSync('where.exe', ['claude'], { encoding: 'utf8', windowsHide: true }).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const exe = out.find((p) => /\.exe$/i.test(p)) || out[0];
    if (exe) return exe;
  } catch {}
  const guess = path.join(os.homedir(), '.local', 'bin', 'claude.exe');
  if (fs.existsSync(guess)) return guess;
  throw new Error('Could not find the claude CLI. Install Claude Code, or set ccPath in settings to the full path of claude.exe.');
}

class ClaudeCodeBrain {
  constructor({ cfg, ctx, emit }) {
    this.cfg = cfg; this.ctx = ctx; this.emit = emit;
    this.proc = null; this.server = null; this.turn = null;
    this.token = crypto.randomBytes(24).toString('hex');
    this.steps = 0; this.signal = null;
  }

  label() { return `Claude Code · ${this.cfg().ccModel || 'default model'}`; }

  async startBridge() {
    if (this.server) return;
    this.server = http.createServer((req, res) => this.onBridge(req, res));
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(0, '127.0.0.1', resolve);
    });
    this.port = this.server.address().port;
  }

  onBridge(req, res) {
    const json = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.headers.authorization !== `Bearer ${this.token}`) return json(401, { error: 'unauthorized' });
    if (req.method === 'GET' && req.url === '/tools') return json(200, { tools: [...tools.COMPUTER_TOOLS, ...tools.EXTRA_TOOLS] });
    if (req.method === 'POST' && req.url === '/call') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 2e6) req.destroy(); });
      req.on('end', async () => {
        let call;
        try { call = JSON.parse(body); } catch { return json(400, { error: 'bad json' }); }
        const signal = this.signal || new AbortController().signal;
        let r;
        if (!this.turn) r = { isError: true, content: [{ type: 'text', text: 'No request is active. Wait for the user.' }] };
        else if (++this.steps > this.cfg().maxSteps) r = { isError: true, content: [{ type: 'text', text: `Step limit of ${this.cfg().maxSteps} reached. Stop and tell the user where things stand.` }] };
        else r = await tools.execute(call.name, call.input, { ...this.ctx, signal, autoShot: true });
        json(200, {
          isError: !!r.isError,
          content: r.content.map((b) => (b.type === 'image' ? { type: 'image', data: b.source.data, mimeType: b.source.media_type } : b)),
        });
      });
      return;
    }
    json(404, { error: 'not found' });
  }

  async start() {
    if (this.proc) return;
    await this.startBridge();
    const cfg = this.cfg();
    const dir = path.join(app.getPath('userData'), 'claude-code');
    const cwd = path.join(dir, 'workdir');
    fs.mkdirSync(cwd, { recursive: true });
    const mcpPath = path.join(dir, 'mcp.json');
    fs.writeFileSync(mcpPath, JSON.stringify({
      mcpServers: {
        [SERVER]: {
          command: process.execPath,
          args: [path.join(__dirname, 'mcp-server.js')],
          env: { ELECTRON_RUN_AS_NODE: '1', HALO_BRIDGE: `http://127.0.0.1:${this.port}`, HALO_TOKEN: this.token },
        },
      },
    }));

    const args = [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--tools', '',                       // no Bash, no file tools: only what this app provides
      '--strict-mcp-config', '--mcp-config', mcpPath,
      '--allowedTools', `mcp__${SERVER}`,
      '--setting-sources', 'project',      // skip your personal hooks, plugins and CLAUDE.md
      '--no-session-persistence',
      '--system-prompt', systemPrompt(cfg),
    ];
    if (cfg.ccModel) args.push('--model', cfg.ccModel);

    // Keep this brain on the Claude Code login even when an API key is set for the other brain.
    const env = { ...process.env };
    for (const k of Object.keys(env)) {
      if (/^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_PROFILE|CLAUDECODE|ELECTRON_RUN_AS_NODE)$/.test(k) || k.startsWith('CLAUDE_CODE_')) delete env[k];
    }

    const proc = spawn(findClaude(cfg), args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = proc;
    this.stderr = '';
    let buf = '';
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      buf += chunk;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) { try { this.onEvent(JSON.parse(line)); } catch {} }
      }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (c) => { this.stderr = (this.stderr + c).slice(-4000); });
    proc.on('error', (err) => this.onExit(err));
    proc.on('exit', (code) => this.onExit(new Error(`claude exited (${code})${this.stderr ? ': ' + this.stderr.trim().split('\n').pop() : ''}`)));
    proc.stdin.on('error', () => {});
  }

  onExit(err) {
    if (!this.proc) return;
    this.proc = null;
    const t = this.turn; this.turn = null;
    if (t) t.reject(err);
  }

  onEvent(ev) {
    if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
      const said = ev.message.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
      if (said && this.turn) { this.turn.text = said; this.emit('text', said); }
    } else if (ev.type === 'result' && this.turn) {
      const t = this.turn; this.turn = null;
      if (ev.is_error && !t.interrupted) t.reject(new Error(typeof ev.result === 'string' && ev.result ? ev.result : `Claude Code ended the turn with: ${ev.subtype}`));
      else t.resolve({ text: t.text || (typeof ev.result === 'string' ? ev.result : ''), interrupted: t.interrupted, usage: ev.usage ? { ...ev.usage, cost: ev.total_cost_usd, turns: ev.num_turns } : null });
    }
  }

  async send(userText, { signal }) {
    await this.start();
    const shot = await scr.screenshot();
    this.steps = 0; this.signal = signal;
    const done = new Promise((resolve, reject) => { this.turn = { resolve, reject, text: '', interrupted: false }; });
    const onAbort = () => this.interrupt();
    signal.addEventListener('abort', onAbort, { once: true });
    this.proc.stdin.write(JSON.stringify({
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text: userText }, shot.block] },
    }) + '\n');
    try { return await done; } finally { signal.removeEventListener('abort', onAbort); }
  }

  interrupt() {
    if (!this.proc || !this.turn) return;
    this.turn.interrupted = true;
    try {
      this.proc.stdin.write(JSON.stringify({ type: 'control_request', request_id: crypto.randomUUID(), request: { subtype: 'interrupt' } }) + '\n');
    } catch {}
    // If the CLI does not wind the turn down promptly, end the process; the next request starts a fresh one.
    const proc = this.proc;
    setTimeout(() => {
      if (this.turn && this.turn.interrupted && this.proc === proc) {
        const t = this.turn; this.turn = null; this.proc = null;
        try { proc.kill(); } catch {}
        t.resolve({ text: t.text, interrupted: true });
      }
    }, 4000);
  }

  reset() { this.stop(); require('./memory').refresh(); }
  stop() {
    const proc = this.proc; this.proc = null;
    const t = this.turn; this.turn = null;
    if (t) t.resolve({ text: t.text, interrupted: true });
    if (proc) { try { proc.stdin.end(); } catch {} try { proc.kill(); } catch {} }
  }
  dispose() { this.stop(); if (this.server) { this.server.close(); this.server = null; } }
}

module.exports = { ClaudeCodeBrain };
