// A minimal MCP server over stdio, started by the claude CLI.
// It owns nothing: every tool call is forwarded to the running app over a
// token-protected localhost bridge, so the app stays the single place actions happen.
const BRIDGE = process.env.HALO_BRIDGE;
const TOKEN = process.env.HALO_TOKEN;

async function bridge(path, body) {
  const res = await fetch(BRIDGE + path, {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`bridge ${path} -> ${res.status}`);
  return res.json();
}

const write = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');

async function handle(msg) {
  const { id, method, params } = msg;
  const reply = (result) => id !== undefined && write({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => id !== undefined && write({ jsonrpc: '2.0', id, error: { code, message } });
  try {
    switch (method) {
      case 'initialize':
        return reply({
          protocolVersion: (params && params.protocolVersion) || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'halo', version: '0.1.0' },
        });
      case 'ping': return reply({});
      case 'tools/list': {
        const { tools } = await bridge('/tools');
        return reply({ tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema })) });
      }
      case 'tools/call': {
        const r = await bridge('/call', { name: params.name, input: params.arguments || {} });
        return reply({ content: r.content, isError: !!r.isError });
      }
      default:
        if (id === undefined) return; // notification
        return fail(-32601, `Method not found: ${method}`);
    }
  } catch (err) {
    if (method === 'tools/call') return reply({ content: [{ type: 'text', text: String(err.message || err) }], isError: true });
    fail(-32000, String(err.message || err));
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    handle(msg);
  }
});
process.stdin.on('end', () => process.exit(0));
