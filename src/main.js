import { face } from './face.js';

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const { open } = window.__TAURI__.dialog;
const $ = (id) => document.getElementById(id);
const gb = (b) => `${(b / 1e9).toFixed(1)} GB`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---------- icons and the C87 mark ----------
const svg = (d, s = 17) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICONS = {
  pen: svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4-4"/>', 15),
  // The phone's iOS 'gearshape': round body, eight short rounded teeth (owner, 2026-12-19).
  gear: svg('<path d="M10.16 3.95L10.26 3.03Q10.34 2.34 11.34 2.34L12.66 2.34Q13.66 2.34 13.74 3.03L13.84 3.95Q13.92 4.65 14.21 4.77A7.6 7.6 0 0 1 15.56 5.32Q15.84 5.44 16.39 5.01L17.11 4.43Q17.66 4.00 18.36 4.70L19.30 5.64Q20.00 6.34 19.57 6.89L18.99 7.61Q18.56 8.16 18.68 8.44A7.6 7.6 0 0 1 19.23 9.79Q19.35 10.08 20.05 10.16L20.97 10.26Q21.66 10.34 21.66 11.34L21.66 12.66Q21.66 13.66 20.97 13.74L20.05 13.84Q19.35 13.92 19.23 14.21A7.6 7.6 0 0 1 18.68 15.56Q18.56 15.84 18.99 16.39L19.57 17.11Q20.00 17.66 19.30 18.36L18.36 19.30Q17.66 20.00 17.11 19.57L16.39 18.99Q15.84 18.56 15.56 18.68A7.6 7.6 0 0 1 14.21 19.23Q13.92 19.35 13.84 20.05L13.74 20.97Q13.66 21.66 12.66 21.66L11.34 21.66Q10.34 21.66 10.26 20.97L10.16 20.05Q10.08 19.35 9.79 19.23A7.6 7.6 0 0 1 8.44 18.68Q8.16 18.56 7.61 18.99L6.89 19.57Q6.34 20.00 5.64 19.30L4.70 18.36Q4.00 17.66 4.43 17.11L5.01 16.39Q5.44 15.84 5.32 15.56A7.6 7.6 0 0 1 4.77 14.21Q4.65 13.92 3.95 13.84L3.03 13.74Q2.34 13.66 2.34 12.66L2.34 11.34Q2.34 10.34 3.03 10.26L3.95 10.16Q4.65 10.08 4.77 9.79A7.6 7.6 0 0 1 5.32 8.44Q5.44 8.16 5.01 7.61L4.43 6.89Q4.00 6.34 4.70 5.64L5.64 4.70Q6.34 4.00 6.89 4.43L7.61 5.01Q8.16 5.44 8.44 5.32A7.6 7.6 0 0 1 9.79 4.77Q10.08 4.65 10.16 3.95Z"/><circle cx="12" cy="12" r="3.2"/>'),
  back: svg('<path d="M15 5l-7 7 7 7"/>'),
  cpu: svg('<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/>'),
  power: svg('<path d="M12 3v8"/><path d="M6.3 7a8 8 0 1 0 11.4 0"/>'),
  phone: svg('<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>'),
  cloud: svg('<path d="M7 18h10a4 4 0 0 0 .6-8A6 6 0 0 0 6 9.5 4.3 4.3 0 0 0 7 18z"/>'),
  folder: svg('<path d="M4 5h6l2 2h8v12H4z"/>'),
  term: svg('<rect x="3" y="4.5" width="18" height="15" rx="2"/><path d="M7 10l3 2.5L7 15M12 15h5"/>'),
  data: svg('<ellipse cx="12" cy="6" rx="7" ry="2.8"/><path d="M5 6v12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8V6M5 12c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8"/>'),
  globe: svg('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.6 3.8 5.6 3.8 9s-1.2 6.4-3.8 9c-2.6-2.6-3.8-5.6-3.8-9S9.4 5.6 12 3z"/>', 18),
  plus: svg('<path d="M12 5v14M5 12h14"/>', 18),
  send: svg('<path d="M12 19V5M5 12l7-7 7 7"/>'),
  stop: '<svg width="12" height="12" viewBox="0 0 12 12"><rect width="12" height="12" rx="2.5" fill="currentColor"/></svg>',
  // The phone's SF 'brain' as two lobes with folds.
  brain: svg('<path d="M12 5.5a3 3 0 0 0-5.6-1.2A3 3 0 0 0 4 9a3 3 0 0 0 .5 5.5A3.2 3.2 0 0 0 8 19.5a3 3 0 0 0 4-1z"/><path d="M12 5.5a3 3 0 0 1 5.6-1.2A3 3 0 0 1 20 9a3 3 0 0 1-.5 5.5 3.2 3.2 0 0 1-3.5 5 3 3 0 0 1-4-1z"/><path d="M12 5.5v13M8 9.5c1.2 0 2 .8 2 2M16 9.5c-1.2 0-2 .8-2 2"/>', 18),
  chev: svg('<path d="M6 9l6 6 6-6"/>', 14),
};
const mark = (s) => `<svg width="${s}" height="${s}" viewBox="0 0 100 100" overflow="visible" aria-hidden="true"><g transform="translate(50 50) scale(1.12) translate(-50 -50)" fill="none" stroke="currentColor" stroke-width="6.31" stroke-linecap="round" stroke-linejoin="round"><path d="M 70.31 65.17 L 58.09 50.00 L 66.27 31.43"/><path d="M 26.70 60.01 L 45.95 57.01 L 57.94 73.38"/><path d="M 52.98 24.82 L 45.95 42.99 L 25.78 45.19"/></g></svg>`;
for (const el of document.querySelectorAll('[data-icon]')) el.innerHTML = ICONS[el.dataset.icon];
for (const el of document.querySelectorAll('[data-mark]')) el.innerHTML = mark(Number(el.dataset.mark));

// Maker logo for a model name (same files as the phone's model list).
const LOGOS = [[/qwen/i, 'qwen-color'], [/llama/i, 'meta-color'], [/gemma/i, 'gemma-color'], [/deepseek/i, 'deepseek-color'], [/phi/i, 'microsoft-color'], [/smol/i, 'huggingface-color'], [/lfm/i, 'liquid']];
function logo(name, sm = false) {
  const hit = LOGOS.find(([re]) => re.test(name ?? ''));
  return hit ? `<span class="logo${sm ? ' sm' : ''}"><img src="logos/${hit[1]}.svg" alt=""></span>` : `<span class="logo${sm ? ' sm' : ''}">${mark(sm ? 13 : 20).replace('currentColor', '#111')}</span>`;
}

// ---------- in-app confirm (replaces window.confirm) ----------
function ask(title, body, yes) {
  $('modal-title').textContent = title;
  $('modal-body').textContent = body;
  $('modal-yes').textContent = yes;
  $('modal').classList.remove('hidden');
  return new Promise((done) => {
    const close = (v) => { $('modal').classList.add('hidden'); done(v); };
    $('modal-yes').onclick = () => close(true);
    $('modal-no').onclick = () => close(false);
  });
}
addEventListener('keydown', (e) => e.key === 'Escape' && !$('modal').classList.contains('hidden') && $('modal-no').click());

// ---------- views ----------
function showChats() {
  $('side-set').classList.add('hidden');
  $('m-set').classList.add('hidden');
  $('side-chats').classList.remove('hidden');
  $('m-chat').classList.remove('hidden');
}
function showPage(k) {
  $('side-chats').classList.add('hidden');
  $('m-chat').classList.add('hidden');
  $('side-set').classList.remove('hidden');
  $('m-set').classList.remove('hidden');
  for (const p of document.querySelectorAll('.page')) p.classList.toggle('hidden', p.id !== `p-${k}`);
  for (const b of document.querySelectorAll('[data-page]')) b.classList.toggle('sel', b.dataset.page === k);
}
$('settings').onclick = () => showPage('model');
$('backchats').onclick = showChats;
for (const b of document.querySelectorAll('[data-page]')) b.onclick = () => showPage(b.dataset.page);

// ---------- model ----------
let busy = false;
function note(text) {
  $('note').textContent = text || 'Any GGUF file works. Bigger models answer better and need more memory.';
}
function modelRow(name, sub, buttons) {
  const row = document.createElement('div');
  row.className = 'row';
  row.innerHTML = `<div class="ml">${logo(name)}<div class="rt"><b>${esc(name)}</b><span>${esc(sub)}</span></div></div>`;
  row.append(...buttons);
  return row;
}
function button(text, ghost, onclick, disabled) {
  const b = document.createElement('button');
  b.className = ghost ? 'btn ghost' : 'btn';
  b.textContent = text;
  b.disabled = !!disabled;
  b.onclick = onclick;
  return b;
}

async function refresh() {
  const s = await invoke('status');
  $('running').innerHTML = s.loading
    ? `${logo('')}<div class="rt"><b>Loading the model…</b></div>`
    : s.model
      ? `${logo(s.model)}<div class="rt"><b>${esc(s.model)}</b><span>Running on this computer</span></div><span class="pill good">Running</span>`
      : '<div class="rt"><b>No model running.</b><span>Run one below so you can chat here and your phone can use it.</span></div>';
  $('stop').disabled = !s.running;
  // Same rule as the phone for a computer model: guess thinking support from the name.
  $('think').classList.toggle('hidden', !/qwen3|r1|think/i.test(s.model ?? ''));
  $('sb-model').innerHTML = s.loading ? '<i class="dot wait"></i>Loading the model…' : s.model ? `<i class="dot"></i>${esc(s.model)} running` : '<i class="dot off"></i>No model running';
  $('addr').textContent = s.linkError ?? `This computer: ${s.ip}, port ${s.port}. If Windows asks, allow Monk AI on private networks.`;
  $('qr').innerHTML = s.qr;
  $('keyfile').classList.toggle('hidden', !s.keyFile);
  const off = busy || s.loading;
  $('models').replaceChildren(
    ...s.models.map((m) => modelRow(m.name, (m.downloaded ? 'On this computer' : 'Not downloaded yet') + (m.sees ? ' · Reads images' : ''), [
      button(s.model === m.name ? 'Running' : m.downloaded ? 'Run' : 'Download', s.model === m.name, () => (m.downloaded ? run(m) : get(m)), off || s.model === m.name),
    ])),
    // Imported models: the app remembers where the file is; Remove only takes it off this list.
    ...s.imported.map((m) => {
      const rm = button('Remove', true, async () => {
        await invoke('remove_import', { path: m.path });
        // A removed model no longer starts by itself at the next launch.
        if (JSON.parse(localStorage.getItem(LAST) ?? 'null')?.path === m.path) localStorage.removeItem(LAST);
        refresh();
      });
      const row = modelRow(m.name, `Imported${m.exists ? '' : ' · File not found'}`, [button(s.model === m.name ? 'Running' : 'Run', s.model === m.name, () => start(m.path, m.name), off || !m.exists || s.model === m.name), rm]);
      row.title = m.path;
      return row;
    }),
  );
}

// The last model run starts by itself at the next launch (owner, 2026-12-12).
const LAST = 'monk.lastModel';

async function start(path, name) {
  localStorage.setItem(LAST, JSON.stringify({ path, name }));
  busy = true;
  note('');
  const t = refresh();
  try {
    await t;
    await invoke('start_model', { path, name });
  } catch (e) {
    note(String(e));
    localStorage.removeItem(LAST);
  }
  busy = false;
  refresh();
}
async function run(m) {
  start(await invoke('model_path', { id: m.id }), m.name);
}
async function get(m) {
  busy = true;
  refresh();
  try {
    const path = await invoke('download', { id: m.id });
    note('');
    busy = false;
    await start(path, m.name);
  } catch (e) {
    note(String(e));
  }
  busy = false;
  refresh();
}
listen('download', (e) => note(`Downloading… ${gb(e.payload.got)}${e.payload.total ? ` of ${gb(e.payload.total)}` : ''}`));

$('pick').onclick = async () => {
  const path = await open({ multiple: false, filters: [{ name: 'GGUF model', extensions: ['gguf'] }] });
  if (!path) return;
  try {
    const m = await invoke('import_model', { path });
    start(m.path, m.name);
  } catch (e) {
    note(String(e));
  }
};
$('stop').onclick = async () => {
  await invoke('stop_model');
  refresh();
};

// ---------- pairing ----------
$('show').onclick = () => {
  const hidden = $('qr').classList.toggle('hidden');
  $('show').textContent = hidden ? 'Show pairing code' : 'Hide pairing code';
};
$('repair').onclick = async () => {
  if (!(await ask('Make a new code?', 'Phones paired with the old code stop working until you pair them again.', 'Make new code'))) return;
  await invoke('new_pairing');
  refresh();
};

// ---------- agents ----------
let agents = [];
let agentId = null; // the agent of the open chat, or of the next new chat
const agentOf = (id) => agents.find((a) => a.id === id) ?? null;
// A chat whose agent was deleted on the phone shows as plain Monk AI.
const avatar = (id, size) => {
  const a = agentOf(id);
  return a ? face(a, size) : `<span class="mark cm">${mark(size - 4)}</span>`;
};

async function loadAgents() {
  const next = await invoke('agent_list');
  // Redraw only on a change, so faces do not restart their motion every sync.
  if (JSON.stringify(next) === JSON.stringify(agents)) return;
  agents = next;
  updateWho();
}

function updateWho() {
  const a = agentOf(agentId);
  $('who').innerHTML = `${a ? face(a, 22) : `<span class="mark cm">${mark(18)}</span>`}<span>${esc(a ? a.name : 'Monk AI')}</span>${ICONS.chev}`;
  $('text').placeholder = `Message ${a ? a.name : 'Monk AI'}`;
  if (!chatId) showEmpty();
}

function showEmpty() {
  const a = agentOf(agentId);
  $('empty').classList.remove('hidden');
  // Plain Monk AI: the C87 mark spins on the empty chat (owner, 2026-12-19).
  $('hello-face').innerHTML = a ? face(a, 64) : `<span class="mark spin">${mark(54)}</span>`;
  $('hello').textContent = a ? `${a.name} is ready.` : greeting();
  $('hello-sub').textContent = a ? 'This chat uses its instructions and its own memories.' : "Your phone's memories and agents are here too.";
}

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? 'Still up? The candles are lit.' : h < 12 ? 'Good morning. The candles are lit.' : h < 18 ? 'Good afternoon. The candles are lit.' : 'Good evening. The candles are lit.';
}

// Switching agent starts a new chat with that agent, as on the phone: a chat keeps the agent it began with.
function pickAgent(id) {
  $('whomenu').classList.add('hidden');
  agentId = id;
  openChat(null);
}

$('who').onclick = (e) => {
  e.stopPropagation();
  const m = $('whomenu');
  m.innerHTML =
    '<div class="sec">Start a chat with</div>' +
    [{ id: null, name: 'Monk AI' }, ...agents]
      .map((x) => `<button class="nb${x.id === agentId ? ' on' : ''}" role="menuitem" data-agent="${esc(x.id ?? '')}">${x.id ? face(x, 22) : `<span class="mark cm">${mark(18)}</span>`}<span class="tt">${esc(x.name)}</span></button>`)
      .join('');
  for (const b of m.querySelectorAll('[data-agent]')) b.onclick = () => pickAgent(b.dataset.agent || null);
  m.classList.toggle('hidden');
};
addEventListener('click', (e) => !$('whomenu').contains(e.target) && $('whomenu').classList.add('hidden'));

// ---------- chat ----------
let chatId = null;
let chatBusy = false;
let chats = [];

// The line under a reply. "Sat with it" is one of several (owner, 2026-12-19); the pick follows the reply, so it stays put.
const DONE = ['Sat with it for', 'Let it steep for', 'Folded it in thirds in', 'Walked the cloister for', 'Counted the beads for', 'Mulled it over by candlelight for', 'Consulted the inner monk for', 'Brewed it for'];
function doneLine(m, n) {
  const parts = [];
  // Picked from the chat id and the reply's place in it, so each chat starts on a different phrase.
  let h = n;
  for (const ch of chatId ?? '') h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  if (m.secs) parts.push(`${DONE[h % DONE.length]} ${m.secs} ${m.secs === 1 ? 'second' : 'seconds'}`);
  if (m.tps) parts.push(`<b>${m.tps} tok/s</b>`);
  if (m.out_tokens) parts.push(`${m.out_tokens} ${m.out_tokens === 1 ? 'token' : 'tokens'}`);
  return parts.length ? `<div class="stats">${parts.join(' · ')}</div>` : '';
}
const THINKING = ['Folding it in thirds…', 'Consulting the inner monk…', 'Walking the cloister…', 'Counting the beads…', 'Letting it steep…', 'No cloud, just thought…', 'Checking your notebook…', 'Gathering thoughts…', 'Choosing each word…'];

// Answers read like a document (Phase 3 on the phone): paragraphs, headings, lists, bold and code. Text is escaped first.
function doc(text) {
  const inline = (s) => s.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>');
  const out = [];
  let list = null;
  const flush = () => { if (list) { out.push(`<${list.tag}>${list.items.join('')}</${list.tag}>`); list = null; } };
  // Thinking models (Qwen3, DeepSeek R1) wrap their reasoning in <think>; the answer is what follows.
  const blocks = esc(String(text).replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim()).split(/```/);
  blocks.forEach((b, i) => {
    if (i % 2) { flush(); out.push(`<pre><code>${b.replace(/^\w*\n/, '')}</code></pre>`); return; }
    let para = [];
    const endPara = () => { if (para.length) { out.push(`<p>${inline(para.join('<br>'))}</p>`); para = []; } };
    for (const line of b.split('\n')) {
      const h = line.match(/^#{1,6}\s+(.*)/);
      const li = line.match(/^\s*(?:[-*•]|(\d+)[.)])\s+(.*)/);
      if (h) { endPara(); flush(); out.push(`<h3>${inline(h[1])}</h3>`); }
      else if (li) { endPara(); const tag = li[1] ? 'ol' : 'ul'; if (list?.tag !== tag) { flush(); list = { tag, items: [] }; } list.items.push(`<li>${inline(li[2])}</li>`); }
      else if (!line.trim()) { endPara(); flush(); }
      else { flush(); para.push(line); }
    }
    endPara();
    flush();
  });
  return out.join('');
}

function scrollDown() {
  $('scroll').scrollTop = $('scroll').scrollHeight;
}
function addUser(text, files) {
  if (files?.length) $('log').insertAdjacentHTML('beforeend', `<div class="ufiles">${files.map((f) => (f.kind === 'image' ? '🖼 ' : '📄 ') + esc(f.name)).join(' · ')}</div>`);
  const d = document.createElement('div');
  d.className = 'u';
  d.textContent = text;
  $('log').append(d);
}

// ---------- attach (+), as on the phone: up to 3 photos, PDFs or text files a message ----------
const MAX_ATTACHMENTS = 3;
const PHOTO_LONG_SIDE = 768;
let pending = [];
const tidy = (s) => s.replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
const ext = (name) => name.toLowerCase().split('.').pop() ?? '';
function drawChips() {
  $('chips').classList.toggle('hidden', !pending.length);
  $('chips').innerHTML = pending
    .map((a, i) => `<div class="fchip">${a.kind === 'image' ? `<img src="${a.data}" alt="" />` : '📄'}<span>${esc(a.name)}</span><button type="button" data-drop="${i}" aria-label="Remove ${esc(a.name)}">×</button></div>`)
    .join('');
  for (const b of $('chips').querySelectorAll('[data-drop]')) b.onclick = () => { pending.splice(Number(b.dataset.drop), 1); drawChips(); };
}
function showErr(text) {
  for (const el of $('log').querySelectorAll('.err')) el.remove();
  $('empty').classList.add('hidden');
  $('log').insertAdjacentHTML('beforeend', `<div class="err">${esc(text)}</div>`);
  scrollDown();
}
async function toJpeg(file) {
  const img = await createImageBitmap(file);
  const k = Math.min(1, PHOTO_LONG_SIDE / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k);
  c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8);
}
async function readOne(f) {
  if (f.type.startsWith('image/')) return { kind: 'image', name: f.name, data: await toJpeg(f) };
  if (f.type === 'application/pdf' || ext(f.name) === 'pdf') return { kind: 'document', name: f.name, data: await invoke('pdf_text', new Uint8Array(await f.arrayBuffer())) };
  if (f.type.startsWith('text/') || f.type === 'application/json' || ['txt', 'md', 'markdown', 'csv', 'json'].includes(ext(f.name))) {
    const text = tidy(await f.text());
    if (!text) throw 'This file is empty.';
    return { kind: 'document', name: f.name, data: text };
  }
  throw 'Monk AI can read photos, PDFs and text files.';
}
$('add').onclick = () => {
  if (pending.length >= MAX_ATTACHMENTS) return showErr(`Up to ${MAX_ATTACHMENTS} photos or files a message.`);
  $('pick').click();
};
$('pick').onchange = async () => {
  const files = [...$('pick').files].slice(0, MAX_ATTACHMENTS - pending.length);
  $('pick').value = '';
  for (const f of files) {
    try {
      pending.push(await readOne(f));
    } catch (e) {
      showErr(typeof e === 'string' ? e : 'This file could not be read.');
    }
  }
  drawChips();
};
function addAnswer(m, n) {
  const d = document.createElement('div');
  d.className = 'a';
  d.innerHTML = `<span class="who">${avatar(agentId, 26)}</span><div class="stack">${lookupLine(m.lookup)}<div class="doc">${doc(m.content)}${doneLine(m, n)}</div></div>`;
  $('log').append(d);
  return d;
}

function dayOf(ms) {
  const d = new Date(ms), now = new Date();
  const days = Math.floor((new Date(now.toDateString()) - new Date(d.toDateString())) / 864e5);
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : days < 7 ? 'This week' : days < 31 ? 'This month' : 'Earlier';
}

function drawChats() {
  const q = $('search').value.trim().toLowerCase();
  const list = $('chatlist');
  list.replaceChildren();
  let last = '';
  for (const c of chats.filter((c) => !q || c.title.toLowerCase().includes(q))) {
    const day = dayOf(c.updated_at);
    if (day !== last) {
      list.insertAdjacentHTML('beforeend', `<div class="sec">${day}</div>`);
      last = day;
    }
    const b = document.createElement('button');
    b.className = `nb${c.id === chatId ? ' sel' : ''}`;
    b.innerHTML = `${avatar(c.assistant_id, 22)}<span class="tt">${esc(c.title)}</span>`;
    b.onclick = () => openChat(c.id);
    list.append(b);
  }
}
async function loadChats() {
  chats = await invoke('chat_list');
  drawChats();
}
$('search').oninput = drawChats;

async function openChat(id) {
  chatId = id || null;
  $('log').replaceChildren();
  if (chatId) agentId = chats.find((c) => c.id === chatId)?.assistant_id ?? null;
  $('ctitle').textContent = chatId ? (chats.find((c) => c.id === chatId)?.title ?? 'Chat') : 'New chat';
  updateWho();
  drawChats();
  if (!chatId) return;
  $('empty').classList.add('hidden');
  const msgs = await invoke('chat_open', { id: chatId });
  msgs.forEach((m, i) => (m.role === 'user' ? addUser(m.content, m.files) : addAnswer(m, i)));
  scrollDown();
}
$('newchat').onclick = () => { agentId = null; openChat(null); };

const grow = () => { $('text').style.height = 'auto'; $('text').style.height = `${$('text').scrollHeight}px`; };
$('text').oninput = () => { grow(); $('send').disabled = !$('text').value.trim() && !chatBusy; };
$('text').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!chatBusy) $('say').requestSubmit(); } };

// Think before answering: the phone's brain button, saved like the phone's setting. Shown only for thinking models.
let thinkOn = localStorage.getItem('monk.think') === '1';
const drawThink = () => { $('think').classList.toggle('on', thinkOn); $('think').setAttribute('aria-pressed', String(thinkOn)); };
$('think').onclick = () => { thinkOn = !thinkOn; localStorage.setItem('monk.think', thinkOn ? '1' : '0'); drawThink(); };
drawThink();

// Web search (the globe), as on the phone: on only with a service connected; tapping it without one opens Settings > Web search.
let webOn = localStorage.getItem('monk.web') === '1';
let web = { provider: null, providers: [] };
const lookupLine = (label) => (label ? `<div class="lookup">${ICONS.globe}<span>${esc(label)}</span></div>` : '');
const drawWeb = () => { const on = webOn && !!web.provider; $('web').classList.toggle('on', on); $('web').setAttribute('aria-pressed', String(on)); };
$('web').onclick = () => {
  if (!web.provider) return showPage('web');
  webOn = !webOn;
  localStorage.setItem('monk.web', webOn ? '1' : '0');
  drawWeb();
};
let webPick = null;
async function loadWeb() {
  web = await invoke('web_get');
  webPick = webPick ?? web.provider ?? web.providers[0]?.id;
  $('web-list').innerHTML = web.providers
    .map((p) => `<label class="row"><input type="radio" name="websvc" value="${p.id}"${p.id === webPick ? ' checked' : ''} /><div class="rt"><b>${esc(p.name)}</b><span>${p.id === web.provider ? 'Connected' : esc(p.keyPage)}</span></div></label>`)
    .join('');
  for (const r of $('web-list').querySelectorAll('input')) r.onchange = () => { webPick = r.value; };
  $('web-clear').classList.toggle('hidden', !web.provider);
  drawWeb();
}
$('web-save').onclick = async () => {
  try {
    await invoke('web_set', { provider: webPick, key: $('web-key').value });
    $('web-key').value = '';
    webOn = true;
    localStorage.setItem('monk.web', '1');
    await loadWeb();
  } catch (e) {
    $('web-note').textContent = String(e);
  }
};
$('web-clear').onclick = async () => { await invoke('web_clear'); await loadWeb(); };
loadWeb();

// While a reply streams, Send turns into Stop, as on the phone.
function busyButton(on) {
  $('send').classList.toggle('stop', on);
  $('send').innerHTML = on ? ICONS.stop : ICONS.send;
  $('send').setAttribute('aria-label', on ? 'Stop' : 'Send');
  $('send').disabled = !on && !$('text').value.trim();
  $('think').disabled = on;
  $('add').disabled = on;
  $('web').disabled = on;
}

// A thinking model writes "<think>…</think>" first: show the thought dimmed above the answer while it streams.
function live(text) {
  const end = text.indexOf('</think>');
  const thought = (end < 0 ? (/^\s*<think>/.test(text) ? text : '') : text.slice(0, end)).replace('<think>', '').trim();
  const answer = end < 0 ? (thought || /^\s*<think>/.test(text) ? '' : text) : text.slice(end + 8);
  return (thought ? `<div class="thought">${esc(thought)}</div>` : '') + doc(answer);
}

$('say').onsubmit = async (e) => {
  e.preventDefault();
  if (chatBusy) return invoke('chat_stop');
  const text = $('text').value.trim();
  if (!text) return;
  const files = pending;
  pending = [];
  drawChips();
  chatBusy = true;
  busyButton(true);
  $('empty').classList.add('hidden');
  for (const el of $('log').querySelectorAll('.err')) el.remove();
  $('text').value = '';
  grow();
  addUser(text, files);
  const n = $('log').children.length;
  const reply = addAnswer({ content: '' }, n);
  const body = reply.querySelector('.doc');
  body.innerHTML = `<div class="think"><span class="mark spin">${mark(20)}</span><span class="shim">${THINKING[Math.floor(Math.random() * THINKING.length)]}</span></div>`;
  let k = 0;
  const lines = setInterval(() => { const s = body.querySelector('.shim'); if (s) s.textContent = THINKING[++k % THINKING.length]; }, 1800);
  scrollDown();
  let got = '';
  const off = await listen('chat-token', (ev) => {
    if (ev.payload.id && chatId && ev.payload.id !== chatId) return;
    got += ev.payload.token;
    body.innerHTML = live(got);
    scrollDown();
  });
  // "Searching the web…", then "Searched the web (…)": the line above the reply, as the phone's card.
  const offLookup = await listen('chat-lookup', (ev) => {
    reply.querySelector('.lookup')?.remove();
    body.insertAdjacentHTML('beforebegin', lookupLine(ev.payload.label));
  });
  try {
    const think = thinkOn && !$('think').classList.contains('hidden');
    const r = await invoke('chat_send', { conversationId: chatId, text, assistantId: chatId ? null : agentId, think, web: webOn && !!web.provider, today: new Date().toDateString(), files });
    chatId = r.id;
    body.innerHTML = live(got) + doneLine({ secs: r.secs, tps: r.tps, out_tokens: r.tokens }, n);
    await loadChats();
    $('ctitle').textContent = chats.find((c) => c.id === chatId)?.title ?? 'Chat';
  } catch (err) {
    // The message was not answered: give the text back so nothing typed is lost.
    reply.remove();
    $('log').lastElementChild?.remove();
    if (files.length) $('log').lastElementChild?.remove();
    pending = files;
    drawChips();
    $('text').value = text;
    grow();
    $('log').insertAdjacentHTML('beforeend', `<div class="err">${esc(String(err))}</div>`);
    if (!$('log').querySelector('.u')) showEmpty();
  }
  clearInterval(lines);
  off();
  offLookup();
  chatBusy = false;
  busyButton(false);
  scrollDown();
};

// ---------- settings switches ----------
$('wipe').onclick = async () => {
  if (!(await ask('Delete synced data?', 'This deletes the copy of your Monk AI data on this computer. A paired phone puts it back at its next sync; unpair first to stop that.', 'Delete'))) return;
  await invoke('wipe_synced');
  await openChat(null);
  await loadChats();
  await loadAgents();
};

async function showVault() {
  const v = await invoke('vault_folder');
  $('vault-path').textContent = v ?? 'No folder chosen.';
  $('vault-clear').classList.toggle('hidden', !v);
}
$('vault-pick').onclick = async () => {
  const path = await open({ directory: true, multiple: false });
  if (!path) return;
  try {
    await invoke('set_vault', { path });
  } catch (err) {
    $('vault-path').textContent = String(err);
    return;
  }
  showVault();
};
$('vault-clear').onclick = async () => {
  await invoke('set_vault', { path: null });
  showVault();
};

$('commands').onchange = async (e) => {
  try {
    await invoke('set_commands', { on: e.target.checked });
  } catch {}
  e.target.checked = await invoke('commands_on');
};
$('autostart').onchange = async (e) => {
  try {
    await invoke('set_autostart', { on: e.target.checked });
  } catch {}
  e.target.checked = await invoke('autostart');
};

// Away from home (relay): what the connection is doing, in words.
const AWAY_STATES = {
  off: ['off', 'Off. Your phone reaches this computer only on the same Wi-Fi.'],
  'not-set-up': ['off', 'The relay is not set up in this version.'],
  connecting: ['wait', 'Connecting to the relay…'],
  connected: ['', 'Connected. Your phone can reach this computer from anywhere.'],
};
async function showAway() {
  const a = await invoke('away_mode');
  $('away').checked = a.on;
  $('awake').checked = a.awake;
  $('awake').disabled = !a.on;
  const [dot, words] = AWAY_STATES[a.state] ?? ['wait', "Can't reach the relay right now. Trying again soon."];
  $('away-state').innerHTML = `<i class="dot ${dot}"></i> ${words}`;
  $('sb-away').innerHTML = `${ICONS.cloud.replace(/width="17" height="17"/, 'width="13" height="13"')} Away ${a.on ? 'on' : 'off'}`;
}
$('away').onchange = async (e) => {
  await invoke('set_away', { on: e.target.checked });
  showAway();
};
$('awake').onchange = async (e) => {
  await invoke('set_awake', { on: e.target.checked });
  showAway();
};
// The tray menu can switch away mode too.
listen('away-changed', showAway);

(async () => {
  showAway();
  showVault();
  await loadAgents();
  await loadChats();
  showEmpty();
  $('send').disabled = true;
  $('commands').checked = await invoke('commands_on');
  $('autostart').checked = await invoke('autostart');
  const s = await invoke('status');
  const last = JSON.parse(localStorage.getItem(LAST) ?? 'null');
  if (last && !s.model && !s.loading) start(last.path, last.name);
  else refresh();
})();
setInterval(refresh, 3000);
// The relay connects in the background, so its line updates too.
setInterval(showAway, 3000);
// Chats and agents from the phone arrive with its syncs.
setInterval(() => !chatBusy && (loadChats(), loadAgents()), 15000);
