// Long-term memory, kept as plain files so it survives restarts and the user can read or edit it.
//
//   memory/
//     MEMORY.md            index of every note (rebuilt automatically, for people to read)
//     notes/<slug>.md      one thing learned per file: a small header, then the note
//     journal/YYYY-MM-DD.md  what was asked each day and how it went (written by the app)
//
// Notes are what the assistant chose to remember. The journal is the raw history it can search.
const fs = require('fs');
const path = require('path');

const KINDS = ['preference', 'correction', 'about-user', 'how-to', 'place', 'fact'];
const ALWAYS_IN_FULL = new Set(['preference', 'correction', 'about-user']); // short, and they shape every reply
const PROMPT_BUDGET = 7000;   // characters of memory loaded into each conversation
const NOTE_LIMIT = 1500;      // characters per note

let dir = null;
let frozen = null;            // the memory text given to the current conversation

function init(root) {
  dir = root;
  fs.mkdirSync(path.join(dir, 'notes'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'journal'), { recursive: true });
  if (!fs.existsSync(path.join(dir, 'MEMORY.md'))) writeIndex();
}
const where = () => dir;

const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'note';
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const clock = () => new Date().toTimeString().slice(0, 5);
const oneLine = (s, n = 140) => { const t = String(s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

// ---------- notes ----------
function parse(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  const head = {};
  if (m) for (const line of m[1].split(/\r?\n/)) { const i = line.indexOf(':'); if (i > 0) head[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
  return {
    id: path.basename(file, '.md'),
    title: head.title || path.basename(file, '.md'),
    kind: KINDS.includes(head.kind) ? head.kind : 'fact',
    created: head.created || '', updated: head.updated || head.created || '',
    used: Number(head.used) || 0,
    body: (m ? m[2] : raw).trim(),
  };
}

function write(note) {
  const text = `---\ntitle: ${oneLine(note.title, 100)}\nkind: ${note.kind}\ncreated: ${note.created}\nupdated: ${note.updated}\nused: ${note.used}\n---\n\n${note.body.trim()}\n`;
  fs.writeFileSync(path.join(dir, 'notes', `${note.id}.md`), text);
}

function all() {
  let files = [];
  try { files = fs.readdirSync(path.join(dir, 'notes')).filter((f) => f.endsWith('.md')); } catch {}
  const notes = [];
  for (const f of files) { try { notes.push(parse(path.join(dir, 'notes', f))); } catch {} }
  return notes.sort((a, b) => (b.updated || '').localeCompare(a.updated || ''));
}

function writeIndex() {
  const notes = dir ? all() : [];
  const lines = ['# What Halo remembers', '', 'Each line is one note in the notes folder. You can edit or delete the files; Halo reads them fresh in each new conversation.', ''];
  for (const k of KINDS) {
    const group = notes.filter((n) => n.kind === k);
    if (!group.length) continue;
    lines.push(`## ${k}`, '');
    for (const n of group) lines.push(`- [${n.title}](notes/${n.id}.md): ${oneLine(n.body, 110)}`);
    lines.push('');
  }
  if (!notes.length) lines.push('Nothing yet.', '');
  fs.writeFileSync(path.join(dir, 'MEMORY.md'), lines.join('\n'));
}

// Save something learned. A note with the same title (or id) is updated instead of duplicated.
function remember({ title, content, kind, id }) {
  title = oneLine(title || '', 100);
  content = String(content || '').trim().slice(0, NOTE_LIMIT);
  if (!title || !content) throw new Error('A memory needs a title and content.');
  if (looksSecret(content) || looksSecret(title)) throw new Error('That looks like a password, key, or card number. Secrets are never stored in memory; do not retry with it.');
  const notes = all();
  const wanted = id ? slugify(id) : slugify(title);
  const existing = notes.find((n) => n.id === wanted) || notes.find((n) => n.title.toLowerCase() === title.toLowerCase());
  const note = existing
    ? { ...existing, title, body: content, kind: KINDS.includes(kind) ? kind : existing.kind, updated: today() }
    : { id: wanted, title, kind: KINDS.includes(kind) ? kind : 'fact', created: today(), updated: today(), used: 0, body: content };
  write(note);
  writeIndex();
  return { note, updated: !!existing };
}

function forget(idOrTitle) {
  const key = String(idOrTitle || '').trim().toLowerCase();
  const note = all().find((n) => n.id === slugify(key) || n.title.toLowerCase() === key);
  if (!note) return null;
  fs.unlinkSync(path.join(dir, 'notes', `${note.id}.md`));
  writeIndex();
  return note;
}

function looksSecret(s) {
  return /\b(?:\d[ -]?){13,19}\b/.test(s)                                   // card-length digit runs
    || /\b(sk|pk|rk|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{16,}/.test(s)        // common key prefixes
    || /\b(password|passcode|pin|secret|api[ _-]?key|token)\b\s*(is|=|:)\s*\S+/i.test(s);
}

// ---------- journal ----------
function journal({ request, source, outcome, reply }) {
  if (!dir) return;
  try {
    const file = path.join(dir, 'journal', `${today()}.md`);
    const head = fs.existsSync(file) ? '' : `# ${today()}\n\n`;
    const how = source === 'voice' ? 'said' : 'typed';
    let entry = `- ${clock()} user ${how}: ${oneLine(request, 300)}\n`;
    if (reply) entry += `  - Halo: ${oneLine(reply, 300)}\n`;
    if (outcome && outcome !== 'done') entry += `  - outcome: ${outcome}\n`;
    fs.appendFileSync(file, head + entry);
  } catch {}
}

// ---------- search ----------
const STOP = new Set('the a an and or of to in on at for with is are was were be it its this that my your i you me do does did how what where when which can could should would please'.split(' '));
const words = (s) => String(s).toLowerCase().match(/[a-z0-9]+/g)?.filter((w) => w.length > 1 && !STOP.has(w)) || [];

function recall(query, limit = 6) {
  const q = [...new Set(words(query))];
  if (!q.length) return { notes: [], journal: [] };
  const score = (text, weight = 1) => { const t = ` ${String(text).toLowerCase()} `; let s = 0; for (const w of q) if (t.includes(w)) s += weight; return s; };

  const notes = all().map((n) => ({ n, s: score(n.title, 3) + score(n.body) + score(n.kind) }))
    .filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.n);
  for (const n of notes) { try { write({ ...n, used: n.used + 1 }); } catch {} }

  const lines = [];
  let files = [];
  try { files = fs.readdirSync(path.join(dir, 'journal')).filter((f) => f.endsWith('.md')).sort().reverse().slice(0, 120); } catch {}
  for (const f of files) {
    const day = f.slice(0, -3);
    const rows = fs.readFileSync(path.join(dir, 'journal', f), 'utf8').split(/\r?\n(?=- )/).filter((r) => r.startsWith('- '));
    for (const r of rows) { const s = score(r); if (s > 0) lines.push({ s, text: `${day} ${r.replace(/^- /, '').replace(/\s*\n\s*/g, ' | ')}` }); }
  }
  lines.sort((a, b) => b.s - a.s);
  return { notes, journal: lines.slice(0, limit).map((l) => oneLine(l.text, 420)) };
}

// ---------- what each conversation starts with ----------
function build() {
  const notes = all();
  if (!notes.length) return 'You have not saved anything yet.';
  const full = notes.filter((n) => ALWAYS_IN_FULL.has(n.kind));
  const rest = notes.filter((n) => !ALWAYS_IN_FULL.has(n.kind)).sort((a, b) => (b.used - a.used) || (b.updated || '').localeCompare(a.updated || ''));
  const out = [];
  let left = PROMPT_BUDGET;
  const add = (line) => { if (line.length + 1 > left) return false; out.push(line); left -= line.length + 1; return true; };
  let skipped = 0;
  for (const n of full) if (!add(`- [${n.kind}] ${n.title}: ${oneLine(n.body, 500)}`)) skipped++;
  for (const n of rest) if (!add(`- [${n.kind}] ${n.title}: ${oneLine(n.body, 220)}`)) skipped++;
  if (skipped) out.push(`(${skipped} more notes did not fit here; use recall to find them.)`);
  return out.join('\n');
}

// The text is fixed for the length of a conversation, so the model's cached context stays valid.
function forPrompt() { if (frozen == null) frozen = dir ? build() : ''; return frozen; }
function refresh() { frozen = null; }

// ---------- tools ----------
const TOOLS = [
  {
    name: 'remember',
    description: 'Save something to your long-term memory so you know it in future conversations. Use it when the user states a preference or corrects you, when you learn something about them or their setup, when you work out how to do something on this PC that was not obvious (which app, which menu, what failed first), or when they say "remember". One idea per note. Saving a note with an existing title replaces it. Never store passwords, keys, card numbers, or other secrets.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'A short name you would search for later, like "Preferred browser" or "Exporting from DaVinci Resolve".' },
        content: { type: 'string', description: 'The note itself, written so it makes sense on its own months from now. For corrections and preferences, include why if the user said.' },
        kind: { type: 'string', enum: KINDS, description: 'preference: how they like things done. correction: something you got wrong and what is right. about-user: who they are and what they work on. how-to: steps that worked on this PC. place: where a file, setting or control lives. fact: anything else.' },
      },
      required: ['title', 'content', 'kind'],
    },
  },
  {
    name: 'recall',
    description: 'Search your long-term memory: the notes you saved and the journal of past requests and how they went. Use it before a task you may have done before, when the user refers to something from an earlier session, or when a note listed at the start of the conversation was cut short.',
    input_schema: { type: 'object', properties: { query: { type: 'string', description: 'A few key words.' } }, required: ['query'] },
  },
  {
    name: 'forget',
    description: 'Delete a note from long-term memory, when the user asks you to forget something or a note has turned out to be wrong. To correct a note instead, save it again with remember under the same title.',
    input_schema: { type: 'object', properties: { title: { type: 'string', description: 'The title of the note to delete.' } }, required: ['title'] },
  },
];

function runTool(name, inp) {
  if (name === 'remember') {
    const r = remember(inp);
    return `${r.updated ? 'Updated' : 'Saved'}: "${r.note.title}". It will be there in future conversations.`;
  }
  if (name === 'recall') {
    const r = recall(inp.query);
    if (!r.notes.length && !r.journal.length) return 'Nothing in memory matches that.';
    const parts = [];
    if (r.notes.length) parts.push('Notes:\n' + r.notes.map((n) => `- [${n.kind}] ${n.title} (updated ${n.updated}): ${n.body}`).join('\n'));
    if (r.journal.length) parts.push('From the journal of past requests:\n' + r.journal.map((l) => `- ${l}`).join('\n'));
    return parts.join('\n\n');
  }
  if (name === 'forget') {
    const n = forget(inp.title);
    return n ? `Forgotten: "${n.title}".` : 'No note has that title. Use recall to find the exact title.';
  }
  throw new Error(`Unknown memory tool "${name}"`);
}

module.exports = { init, where, remember, recall, forget, journal, all, forPrompt, refresh, TOOLS, runTool, KINDS };
