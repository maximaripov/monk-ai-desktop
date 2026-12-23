import { face } from './face.js';
import { DEFAULT_TUNING, samplingOf, settle, tuningOf, withTuning } from './logic.js';
import * as pages from './pages.js';
import { caption, speaker } from './talk.js';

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
  mic: svg('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>', 18),
  wave: svg('<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/>', 18),
  send: svg('<path d="M12 19V5M5 12l7-7 7 7"/>'),
  stop: '<svg width="12" height="12" viewBox="0 0 12 12"><rect width="12" height="12" rx="2.5" fill="currentColor"/></svg>',
  // The phone's SF 'brain' as two lobes with folds.
  brain: svg('<path d="M12 5.5a3 3 0 0 0-5.6-1.2A3 3 0 0 0 4 9a3 3 0 0 0 .5 5.5A3.2 3.2 0 0 0 8 19.5a3 3 0 0 0 4-1z"/><path d="M12 5.5a3 3 0 0 1 5.6-1.2A3 3 0 0 1 20 9a3 3 0 0 1-.5 5.5 3.2 3.2 0 0 1-3.5 5 3 3 0 0 1-4-1z"/><path d="M12 5.5v13M8 9.5c1.2 0 2 .8 2 2M16 9.5c-1.2 0-2 .8-2 2"/>', 18),
  chev: svg('<path d="M6 9l6 6 6-6"/>', 14),
  menu: svg('<path d="M5 9h14M5 15h9"/>', 19),
  chat: svg('<path d="M4 5h16v11H9l-5 4z"/>', 21),
  people: svg('<circle cx="9" cy="7.5" r="3.5"/><path d="M2 20c1-4 4-6 7-6s6 2 7 6M16 4a3.5 3.5 0 0 1 0 7M18 14c2 1 3 3 4 6"/>', 21),
  shield: svg('<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/>', 21),
  x: svg('<path d="M6 6l12 12M18 6L6 18"/>', 15),
};
const mark = (s) => `<svg width="${s}" height="${s}" viewBox="0 0 100 100" overflow="visible" aria-hidden="true"><g transform="translate(50 50) scale(1.12) translate(-50 -50)" fill="none" stroke="currentColor" stroke-width="6.31" stroke-linecap="round" stroke-linejoin="round"><path d="M 70.31 65.17 L 58.09 50.00 L 66.27 31.43"/><path d="M 26.70 60.01 L 45.95 57.01 L 57.94 73.38"/><path d="M 52.98 24.82 L 45.95 42.99 L 25.78 45.19"/></g></svg>`;
for (const el of document.querySelectorAll('[data-icon]')) el.innerHTML = ICONS[el.dataset.icon];
for (const el of document.querySelectorAll('[data-mark]')) el.innerHTML = mark(Number(el.dataset.mark));

// Maker logo for a model (lobehub icons, as on the phone; Bonsai uses Prism ML's own mark). Makers that build on
// another's design come first: Bonsai is built on Qwen, Hermes on Llama.
const LOGOS = [[/bonsai|prism/i, 'prism.png'], [/mistral|ministral|mixtral|devstral|magistral/i, 'mistral-color.svg'], [/deepseek/i, 'deepseek-color.svg'], [/qwen|qwq/i, 'qwen.png'], [/hermes|nous/i, 'nousresearch.svg'], [/llama|meta/i, 'meta-color.svg'], [/gemma|google/i, 'gemma-color.svg'], [/\bphi|microsoft/i, 'microsoft-color.svg'], [/smol|huggingface/i, 'huggingface-color.svg'], [/lfm|liquid/i, 'liquid.svg'], [/granite|ibm/i, 'ibm.svg'], [/nemotron|nvidia/i, 'nvidia-color.svg'], [/minicpm|openbmb/i, 'openbmb-color.svg'], [/gpt-oss|openai/i, 'openai.svg'], [/olmo|allen/i, 'ai2-color.svg'], [/glm|zhipu/i, 'zhipu-color.svg'], [/cohere|command-r|aya/i, 'cohere-color.svg']];
// about: what an imported file says about itself (its name, maker and design), checked after the shown name.
function logo(name, sm = false, about = '') {
  const hit = LOGOS.find(([re]) => re.test(name ?? '')) ?? LOGOS.find(([re]) => re.test(about ?? ''));
  return hit ? `<span class="logo${sm ? ' sm' : ''}"><img src="logos/${hit[1]}" alt=""></span>` : `<span class="logo${sm ? ' sm' : ''}">${mark(sm ? 13 : 20).replace('currentColor', '#111')}</span>`;
}

// Black single-colour marks, turned white on a dark screen when shown without their white tile.
const MONO = /ibm|openai|nousresearch|prism/;

// The maker's logo with no tile behind it, for the model pill and its menu (owner, 2026-12-19).
function bareLogo(name, about = '') {
  const hit = LOGOS.find(([re]) => re.test(name ?? '')) ?? LOGOS.find(([re]) => re.test(about ?? ''));
  return hit ? `<span class="bare"><img src="logos/${hit[1]}" alt=""${MONO.test(hit[1]) ? ' class="mono"' : ''}></span>` : `<span class="bare">${mark(13)}</span>`;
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

// ---------- views (d3, owner 2026-12-20): the phone's five tabs in a capsule, past chats over a blurred chat ----------
const TABS = { chat: 'm-chat', agents: 'm-agents', mem: 'm-mem', priv: 'm-set', set: 'm-set' };
const PRIV = new Set(['web', 'vault', 'cmds', 'data']);
// Pages that are drawn when opened.
const DRAW = { usage: () => pages.drawUsage(), voice: () => pages.drawVoice(), memo: () => pages.drawMemo(), web: () => pages.drawWeb(web, webChanged) };
let tab = 'chat';
function showTab(t, home = true) {
  tab = t;
  pastChats(false);
  for (const id of new Set(Object.values(TABS))) $(id).classList.toggle('hidden', id !== TABS[t]);
  for (const b of document.querySelectorAll('[data-tab]')) b.classList.toggle('on', b.dataset.tab === t);
  if (home && (t === 'set' || t === 'priv')) {
    for (const p of document.querySelectorAll('#m-set .page')) p.classList.toggle('hidden', p.id !== `p-home-${t}`);
  }
  if (t === 'agents') pages.drawAgents();
  if (t === 'mem') pages.loadMemory();
  if (t === 'set' && home) pages.drawHome();
  if (t === 'chat') $('text').focus();
}
function showPage(k) {
  showTab(tab === 'set' || tab === 'priv' ? tab : PRIV.has(k) ? 'priv' : 'set', false);
  for (const p of document.querySelectorAll('#m-set .page')) p.classList.toggle('hidden', p.id !== `p-${k}`);
  if (k === 'model') {
    drawVoiceModels();
    // Newer models, when there are any; the page is already drawn with the last list.
    invoke('models_refresh').then((changed) => changed && refresh(), () => {});
  }
  DRAW[k]?.();
}
const showChats = () => showTab('chat');
for (const b of document.querySelectorAll('[data-tab]')) b.onclick = () => showTab(b.dataset.tab);
for (const b of document.querySelectorAll('[data-page]')) b.onclick = () => showPage(b.dataset.page);
for (const b of document.querySelectorAll('[data-back]')) b.onclick = () => showTab(tab);

function pastChats(open) {
  $('side-chats').classList.toggle('hidden', !open);
  $('scrim').classList.toggle('hidden', !open);
  document.querySelector('.app').classList.toggle('blurred', open);
  if (open) { $('search').value = ''; drawChats(); $('search').focus(); }
}
$('pastbtn').onclick = () => pastChats(true);
$('scrim').onclick = () => pastChats(false);
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('side-chats').classList.contains('hidden')) return pastChats(false);
  if (!e.ctrlKey || e.altKey) return;
  const t = ['chat', 'agents', 'mem', 'priv', 'set'][Number(e.key) - 1];
  if (t) { e.preventDefault(); showTab(t); }
  else if (e.key.toLowerCase() === 'k') { e.preventDefault(); showTab('chat'); pastChats(true); }
  else if (e.key.toLowerCase() === 'n') { e.preventDefault(); $('newchat').click(); }
});

// ---------- model ----------
let busy = false;
function note(text) {
  $('note').textContent = text || 'Any GGUF file works. Bigger models answer better and need more memory.';
}
function modelRow(name, sub, buttons, about = '') {
  const row = document.createElement('div');
  row.className = 'row';
  row.innerHTML = `<div class="ml">${logo(name, false, about)}<div class="rt"><b>${esc(name)}</b><span>${esc(sub)}</span></div></div>`;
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

let lastStatus = null;
// The phone's filters. New models come first, then the ones tested by hand; what is on this computer is always on top.
const FILTERS = [['all', 'All'], ['here', 'On this computer'], ['vision', 'Reads images'], ['thinking', 'Thinks'], ['coding', 'Coding'], ['small', 'Under 2 GB']];
let modelFilter = 'all';
const isNew = (m) => !!m.added && Date.now() - Date.parse(m.added) < 90 * 86_400_000;
const inFilter = (m) => modelFilter === 'all' || (modelFilter === 'here' ? m.downloaded : modelFilter === 'small' ? m.fileBytes < 2e9 : m.tags.includes(modelFilter));
const shownModels = (all) => all.filter(inFilter).sort((a, b) => b.downloaded - a.downloaded || (b.added ?? '').localeCompare(a.added ?? '') || b.fileBytes - a.fileBytes);
// Chat models under 1.5B often miss memories and details; the phone says so too. The size is read from the name.
const isSmall = (m) => !m.sees && Number(m.name.match(/([\d.]+)B\b/)?.[1] ?? Infinity) < 1.5;
function modelFacts(m) {
  const gb = (n) => `${(n / 1e9).toFixed(1)} GB`;
  return [
    m.downloaded ? 'On this computer' : gb(m.fileBytes + (m.mmproj?.fileBytes ?? 0)),
    m.sees && 'Reads images',
    m.tags.includes('thinking') && 'Thinks',
    m.tags.includes('coding') && 'Coding',
    `Needs about ${gb(m.requiredMemoryBytes)} of memory`,
    isSmall(m) && 'Small, can miss things',
    m.notRecommended ? 'Not recommended' : isNew(m) && 'New',
  ].filter(Boolean).join(' · ');
}
function drawFilters() {
  $('mfilters').replaceChildren(
    ...FILTERS.map(([id, text]) => {
      const b = button(text, modelFilter !== id, () => {
        modelFilter = id;
        drawFilters();
        refresh();
      });
      b.setAttribute('aria-pressed', String(modelFilter === id));
      return b;
    }),
  );
}
drawFilters();
async function refresh() {
  const s = await invoke('status');
  lastStatus = s;
  document.body.classList.toggle('has-plus', s.plus === true);
  drawPill();
  $('running').innerHTML = s.loading
    ? `${logo('')}<div class="rt"><b>Loading the model…</b></div>`
    : s.model
      ? `${logo(s.model, false, s.imported?.find((i) => i.name === s.model)?.about)}<div class="rt"><b>${esc(s.model)}</b><span>Running on this computer</span></div><span class="pill good">Running</span>`
      : '<div class="rt"><b>No model running.</b><span>Run one below so you can chat here and your phone can use it.</span></div>';
  $('stop').disabled = !s.running;
  // Same rule as the phone for a computer model: guess thinking support from the name.
  $('think').classList.toggle('hidden', !(s.models.find((m) => m.name === s.model)?.tags.includes('thinking') ?? /qwen3|r1|think/i.test(s.model ?? '')));
  $('sb-model').innerHTML = s.loading ? '<i class="dot wait"></i>Loading the model…' : s.model ? `<i class="dot"></i>${esc(s.model)} running` : '<i class="dot off"></i>No model running';
  $('addr').textContent = s.linkError ?? `This computer: ${s.ip}, port ${s.port}. If Windows asks, allow Monk AI on private networks.`;
  $('qr').innerHTML = s.qr;
  $('keyfile').classList.toggle('hidden', !s.keyFile);
  const off = busy || s.loading;
  $('models').replaceChildren(
    ...shownModels(s.models).map((m) => {
      const row = modelRow(m.name, modelFacts(m), [
        button(s.model === m.name ? 'Running' : m.downloaded ? 'Run' : 'Download', s.model === m.name, () => (m.downloaded ? run(m) : get(m)), off || s.model === m.name),
      ]);
      if (m.notRecommended) row.title = m.notRecommended;
      return row;
    }),
    // Imported models: the app remembers where the file is; Remove only takes it off this list.
    ...s.imported.map((m) => {
      const rm = button('Remove', true, async () => {
        await invoke('remove_import', { path: m.path });
        // A removed model no longer starts by itself at the next launch.
        if (JSON.parse(localStorage.getItem(LAST) ?? 'null')?.path === m.path) localStorage.removeItem(LAST);
        refresh();
      });
      const row = modelRow(m.name, `Imported${m.exists ? '' : ' · File not found'}`, [button(s.model === m.name ? 'Running' : 'Run', s.model === m.name, () => start(m.path, m.name), off || !m.exists || s.model === m.name), rm], m.about);
      row.title = m.path;
      return row;
    }),
  );
}

// ---------- model settings (over the chat; the phone's ModelSettings.tsx) ----------
const TUNING = 'monk.tuning';
const tunings = () => JSON.parse(localStorage.getItem(TUNING) ?? '{}');
const BASIC = [
  { k: 'context', title: 'Context window', desc: 'How much of the chat it can remember at once. A bigger one needs more memory.', opts: [[8192, '8k'], [16384, '16k'], [32768, '32k']], show: (v) => `${v / 1024}k` },
  { k: 'temperature', title: 'Temperature', desc: 'How freely it picks its words.', min: 0, max: 1.5, step: 0.1, ends: ['Exact', 'Creative'] },
  { k: 'answer', title: 'Longest answer', desc: 'Where it stops, even mid-answer. Thinking counts too.', opts: [[512, 'Short'], [1024, 'Normal'], [2048, 'Long']], show: (v) => `${v.toLocaleString('en-US')} tokens` },
  { k: 'think', title: 'Think before answering', desc: 'Slower, better on hard questions. Counts for every model that can think.' },
];
const MORE = [
  { k: 'topP', title: 'Top P', desc: 'Only considers the likeliest words that add up to this share. Lower is safer and plainer.', min: 0.05, max: 1, step: 0.05, ends: ['Safe words', 'Any word'] },
  { k: 'topK', title: 'Top K', desc: 'How many words it chooses from each time. Lower keeps it on track.', min: 1, max: 100, step: 1, ends: ['1 word', '100 words'] },
  { k: 'minP', title: 'Min P', desc: 'Skips words that are much less likely than the best one. Higher cuts more odd words.', min: 0, max: 0.5, step: 0.01, ends: ['Skip none', 'Skip most'] },
  { k: 'repeat', title: 'Repeat penalty', desc: 'Raise it if answers repeat themselves.', min: 1, max: 1.5, step: 0.05, ends: ['Off', 'Strong'] },
  { k: 'same', title: 'Same answer every time', desc: 'The same question gets the same answer.' },
];
function openTune(name) {
  const canThink = !$('think').classList.contains('hidden');
  const from = { ...tuningOf(tunings(), name), think: thinkOn };
  const usual = { ...DEFAULT_TUNING, think: canThink ? false : thinkOn };
  let t = { ...from };
  let more = false;
  const same = (a) => Object.keys(t).every((k) => t[k] === a[k]);
  const places = (x) => (x.step >= 1 ? 0 : x.step >= 0.1 ? 1 : 2);
  const foot = () => {
    $('tune-undo').classList.toggle('hidden', same(from));
    $('tune-reset').disabled = same(usual);
    $('tune-note').textContent = t.context !== from.context ? 'The model restarts when you click Done. It takes a few seconds and stops an answer your phone is waiting for.' : '';
  };
  const box = (x) => {
    const el = document.createElement('div');
    el.className = 'tbox';
    const show = () => (x.show ? x.show(t[x.k]) : x.step ? t[x.k].toFixed(places(x)) : '');
    el.innerHTML = `<div class="top">${x.title}<span>${show()}</span></div><p>${x.desc}</p>`;
    const value = el.querySelector('.top span');
    if (x.opts) {
      const seg = document.createElement('div');
      seg.className = 'seg';
      seg.setAttribute('role', 'tablist');
      seg.setAttribute('aria-label', x.title);
      for (const [v, text] of x.opts) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = text;
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', String(t[x.k] === v));
        b.onclick = () => {
          t[x.k] = v;
          for (const o of seg.children) o.setAttribute('aria-selected', String(o === b));
          value.textContent = show();
          foot();
        };
        seg.append(b);
      }
      el.append(seg);
    } else {
      const inp = document.createElement('input');
      inp.setAttribute('aria-label', x.title);
      if (x.step) {
        Object.assign(inp, { type: 'range', min: x.min, max: x.max, step: x.step });
        inp.value = t[x.k];
        inp.oninput = () => { t[x.k] = Number(Number(inp.value).toFixed(places(x))); value.textContent = show(); foot(); };
        el.append(inp);
        el.insertAdjacentHTML('beforeend', `<div class="ends"><span>${x.ends[0]}</span><span>${x.ends[1]}</span></div>`);
      } else {
        Object.assign(inp, { type: 'checkbox', className: 'tg', checked: t[x.k] });
        inp.onchange = () => { t[x.k] = inp.checked; foot(); };
        value.replaceWith(inp);
      }
    }
    return el;
  };
  const draw = () => {
    $('tune-body').replaceChildren(
      ...BASIC.filter((x) => x.k !== 'think' || canThink).map(box),
      button(more ? 'Fewer settings' : 'More settings', true, () => { more = !more; draw(); }),
      ...(more ? MORE.map(box) : []),
    );
    foot();
  };
  $('tune-logo').innerHTML = bareLogo(name, lastStatus?.imported?.find((i) => i.name === name)?.about);
  $('tune-name').textContent = name;
  draw();
  $('tune').classList.remove('hidden');
  $('tune-done').focus();
  const close = () => $('tune').classList.add('hidden');
  $('tune-close').onclick = close;
  $('tune-undo').onclick = () => { t = { ...from }; draw(); };
  $('tune-reset').onclick = () => { t = { ...usual }; draw(); };
  $('tune-done').onclick = () => {
    const restart = t.context !== from.context && lastStatus?.model === name;
    if (restart && (chatBusy || busy)) return void ($('tune-note').textContent = 'Wait for this answer to finish first.');
    const { think, ...own } = t;
    localStorage.setItem(TUNING, JSON.stringify(withTuning(tunings(), name, own)));
    thinkOn = think;
    localStorage.setItem('monk.think', think ? '1' : '0');
    drawThink();
    close();
    const last = JSON.parse(localStorage.getItem(LAST) ?? 'null');
    if (restart && last?.name === name) start(last.path, name);
  };
}
// No return value: false would cancel the click, and the switches inside would not turn.
$('tune').onclick = (e) => { if (e.target === $('tune')) $('tune-close').click(); };
addEventListener('keydown', (e) => e.key === 'Escape' && !$('tune').classList.contains('hidden') && $('tune-close').click());

// The last model run starts by itself at the next launch (owner, 2026-12-12).
const LAST = 'monk.lastModel';

async function start(path, name) {
  localStorage.setItem(LAST, JSON.stringify({ path, name }));
  busy = true;
  note('');
  const t = refresh();
  try {
    await t;
    await invoke('start_model', { path, name, context: tuningOf(tunings(), name).context });
  } catch (e) {
    note(String(e));
    localStorage.removeItem(LAST);
  }
  busy = false;
  refresh();
}
// ---------- search Hugging Face (Model page) ----------
let hfTurn = 0;
$('hf-form').onsubmit = async (e) => {
  e.preventDefault();
  const words = $('hf-q').value.trim();
  const turn = ++hfTurn;
  const box = $('hf-found');
  const say = (text) => { const p = document.createElement('div'); p.className = 'row'; p.textContent = text; box.replaceChildren(p); };
  box.classList.toggle('hidden', !words);
  if (!words) return;
  say('Searching…');
  try {
    const found = await invoke('hf_search', { words });
    if (turn !== hfTurn) return;
    if (!found.length) return say('Nothing here that this computer can run.');
    box.replaceChildren(...found.map((m) => modelRow(m.name, `by ${m.by} · ${modelFacts({ ...m, sees: !!m.mmproj })} · ${m.license}`, [
      button('Download', false, async () => {
        if (busy) return;
        try {
          await invoke('hf_remember', { model: m });
        } catch (err) {
          return note(String(err));
        }
        get(m);
      }),
    ])));
  } catch (err) {
    if (turn === hfTurn) say(String(err));
  }
};
// The box's own clear button.
$('hf-q').oninput = () => { if (!$('hf-q').value) $('hf-form').requestSubmit(); };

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
listen('download', (e) => !e.payload.id.startsWith('voice-') && note(`Downloading… ${gb(e.payload.got)}${e.payload.total ? ` of ${gb(e.payload.total)}` : ''}`));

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
  if (JSON.stringify(next) === JSON.stringify(agents) && $('who').innerHTML) return;
  agents = next;
  updateWho();
}

function updateWho() {
  const a = agentOf(agentId);
  $('who').innerHTML = `${a ? face(a, 22) : `<span class="mark cm">${mark(18)}</span>`}<span>${esc(a ? a.name : 'Monk AI')}</span>${a ? '' : '<b class="ptag">Monk+</b>'}${ICONS.chev}`;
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
      .map((x) => `<button class="nb who${x.id === agentId ? ' on' : ''}" style="--c:${pages.hue(x.id ? x : null)}" role="menuitem" data-agent="${esc(x.id ?? '')}">${x.id ? face(x, 22) : `<span class="mark cm">${mark(18)}</span>`}<span class="tt">${esc(x.name)}</span></button>`)
      .join('');
  for (const b of m.querySelectorAll('[data-agent]')) b.onclick = () => pickAgent(b.dataset.agent || null);
  $('mmenu').classList.add('hidden');
  m.classList.toggle('hidden');
};
addEventListener('click', (e) => !$('whomenu').contains(e.target) && $('whomenu').classList.add('hidden'));

// ---------- model pill: the running model, and a menu to run another ----------
function drawPill() {
  const s = lastStatus;
  const name = s?.loading ? 'Loading…' : (s?.model ?? 'No model running');
  $('mpill').innerHTML = `${s?.model ? bareLogo(s.model, s.imported?.find((i) => i.name === s.model)?.about) : ''}<span>${esc(name)}</span>${ICONS.chev}`;
}
$('mpill').onclick = (e) => {
  e.stopPropagation();
  const s = lastStatus;
  if (!s) return;
  const m = $('mmenu');
  const rows = [
    ...s.models.filter((x) => x.downloaded).map((x) => ({ name: x.name, go: () => run(x) })),
    ...s.imported.filter((x) => x.exists).map((x) => ({ name: x.name, about: x.about, go: () => start(x.path, x.name) })),
  ];
  m.innerHTML =
    '<div class="sec">Models on this computer</div>' +
    (rows.length ? '' : '<div class="sec" style="text-transform:none">None downloaded yet.</div>') +
    rows.map((x, i) => `<button class="nb${x.name === s.model ? ' on' : ''}" role="menuitem" data-i="${i}">${bareLogo(x.name, x.about)}<span class="tt">${esc(x.name)}</span>${x.name === s.model ? '<span class="ok">✓</span>' : ''}</button>`).join('') +
    (s.model ? `<button class="nb" role="menuitem" data-set="1"><span class="bare">${ICONS.gear ?? ''}</span><span class="tt">Model settings</span></button>` : '') +
    '<button class="nb" role="menuitem" data-more="1"><span class="bare"></span><span class="tt">All models</span></button>';
  for (const b of m.querySelectorAll('[data-i]'))
    b.onclick = () => {
      m.classList.add('hidden');
      const x = rows[+b.dataset.i];
      if (x.name !== s.model && !busy && !s.loading) x.go();
    };
  m.querySelector('[data-set]')?.addEventListener('click', () => { m.classList.add('hidden'); openTune(s.model); });
  m.querySelector('[data-more]').onclick = () => { m.classList.add('hidden'); showPage('model'); };
  $('whomenu').classList.add('hidden');
  m.classList.toggle('hidden');
};
addEventListener('click', (e) => !$('mmenu').contains(e.target) && $('mmenu').classList.add('hidden'));

// ---------- chat list: right-click to pin, rename or delete (the phone's hold menu) ----------
// Pins stay on this computer, as on the phone.
const PINS = 'monk.pins';
// Fixed to the window, not to the chat pane.
document.body.append($('cmenu'));
const pins = () => JSON.parse(localStorage.getItem(PINS) ?? '[]');
const setPin = (id, on) => localStorage.setItem(PINS, JSON.stringify([...(on ? [id] : []), ...pins().filter((x) => x !== id)]));
function chatMenu(e, c, row) {
  e.preventDefault();
  const m = $('cmenu');
  const on = pins().includes(c.id);
  m.innerHTML = `<button class="nb" data-a="pin"><span class="tt">${on ? 'Unpin chat' : 'Pin chat'}</span></button><button class="nb" data-a="rename"><span class="tt">Rename chat</span></button><button class="nb danger" data-a="delete"><span class="tt">Delete chat</span></button>`;
  m.style.left = Math.min(e.clientX, innerWidth - 210) + 'px';
  m.style.top = Math.min(e.clientY, innerHeight - 140) + 'px';
  m.classList.remove('hidden');
  const act = {
    pin: () => { setPin(c.id, !on); drawChats(); },
    rename: () => {
      const inp = document.createElement('input');
      inp.className = 'rn';
      inp.value = c.title;
      row.querySelector('.tt').replaceWith(inp);
      inp.focus();
      inp.select();
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        if (save && inp.value.trim() && inp.value.trim() !== c.title) await invoke('chat_rename', { id: c.id, title: inp.value }).catch((err) => note(String(err)));
        loadChats();
      };
      inp.onkeydown = (k) => { if (k.key === 'Enter') finish(true); if (k.key === 'Escape') finish(false); };
      inp.onblur = () => finish(true);
      inp.onclick = (k) => k.stopPropagation();
    },
    delete: async () => {
      if (!(await ask('Delete this chat?', 'It goes from this computer and from your paired phone. This cannot be undone.', 'Delete'))) return;
      await invoke('chat_delete', { id: c.id });
      setPin(c.id, false);
      if (c.id === chatId) openChat(null);
      loadChats();
    },
  };
  for (const b of m.querySelectorAll('[data-a]')) b.onclick = () => { m.classList.add('hidden'); act[b.dataset.a](); };
}
addEventListener('click', (e) => !$('cmenu').contains(e.target) && $('cmenu').classList.add('hidden'));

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
  haloShape();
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
  $('attach').click();
};
$('attach').onchange = async () => {
  const files = [...$('attach').files].slice(0, MAX_ATTACHMENTS - pending.length);
  $('attach').value = '';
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
  const p = pins();
  const found = chats.filter((c) => !q || c.title.toLowerCase().includes(q));
  const ordered = [...found.filter((c) => p.includes(c.id)).sort((a, b) => p.indexOf(a.id) - p.indexOf(b.id)), ...found.filter((c) => !p.includes(c.id))];
  for (const c of ordered) {
    const day = p.includes(c.id) ? 'Pinned' : dayOf(c.updated_at);
    if (day !== last) {
      list.insertAdjacentHTML('beforeend', `<div class="sec">${day}</div>`);
      last = day;
    }
    const b = document.createElement('button');
    b.className = `nb${c.id === chatId ? ' sel' : ''}`;
    b.innerHTML = `${avatar(c.assistant_id, 22)}<span class="tt">${esc(c.title)}</span>`;
    b.onclick = () => openChat(c.id);
    b.oncontextmenu = (e) => chatMenu(e, c, b);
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
  if (tab !== 'chat') showTab('chat');
  pastChats(false);
  $('log').replaceChildren();
  if (chatId) agentId = chats.find((c) => c.id === chatId)?.assistant_id ?? null;
  updateWho();
  drawChats();
  if (!chatId) return;
  $('empty').classList.add('hidden');
  const msgs = await invoke('chat_open', { id: chatId });
  msgs.forEach((m, i) => (m.role === 'user' ? addUser(m.content, m.files) : addAnswer(m, i)));
  scrollDown();
}
$('newchat').onclick = () => { agentId = null; openChat(null); };
$('newchat2').onclick = () => $('newchat').click();

// Halo capsule: one row when empty, the text on top once there is something to send (owner, 2026-12-20).
function haloShape() { $('say').classList.toggle('typing', !!$('text').value.trim() || pending.length > 0); }
const grow = () => { haloShape(); $('text').style.height = 'auto'; $('text').style.height = `${$('text').scrollHeight}px`; };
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
async function loadWeb() {
  web = await invoke('web_get');
  drawWeb();
}
// A key was saved or removed on the Web search page. Saving one turns the globe on.
async function webChanged(saved) {
  if (saved) { webOn = true; localStorage.setItem('monk.web', '1'); }
  await loadWeb();
}
loadWeb();

// While a reply streams, Send turns into Stop, as on the phone.
function busyButton(on) {
  $('send').classList.toggle('stop', on);
  $('say').classList.toggle('busy', on);
  haloShape();
  $('send').innerHTML = on ? ICONS.stop : ICONS.send;
  $('send').setAttribute('aria-label', on ? 'Stop' : 'Send');
  $('send').disabled = !on && !$('text').value.trim();
  $('think').disabled = on;
  $('add').disabled = on;
  $('mic').disabled = on || talking;
  $('web').disabled = on;
}

// A thinking model writes "<think>…</think>" first: show the thought dimmed above the answer while it streams.
const spoken = (text) => (text.includes('</think>') ? text.slice(text.indexOf('</think>') + 8) : /^\s*<think>/.test(text) ? '' : text);
function live(text) {
  const end = text.indexOf('</think>');
  const thought = (end < 0 ? (/^\s*<think>/.test(text) ? text : '') : text.slice(0, end)).replace('<think>', '').trim();
  const answer = end < 0 ? (thought || /^\s*<think>/.test(text) ? '' : text) : text.slice(end + 8);
  return (thought ? `<div class="thought">${esc(thought)}</div>` : '') + doc(answer);
}

$('say').onsubmit = async (e) => {
  e.preventDefault();
  reading?.stop();
  if (chatBusy) return invoke('chat_stop');
  await send($('text').value.trim());
};

// Sends a message and shows the reply as it is written. Returns the answer's text, or null when it was not answered.
async function send(text, talk) {
  if (!text) return null;
  let answer = null;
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
    talk?.feed(spoken(got));
    scrollDown();
  });
  // "Searching the web…", then "Searched the web (…)": the line above the reply, as the phone's card.
  const offLookup = await listen('chat-lookup', (ev) => {
    reply.querySelector('.lookup')?.remove();
    body.insertAdjacentHTML('beforebegin', lookupLine(ev.payload.label));
  });
  try {
    const think = thinkOn && !$('think').classList.contains('hidden');
    const r = await invoke('chat_send', { tuning: samplingOf(tuningOf(tunings(), lastStatus?.model)), conversationId: chatId, text, assistantId: chatId ? null : agentId, think, web: webOn && !!web.provider, today: new Date().toDateString(), files, talk: !!talk });
    chatId = r.id;
    // The saved text is the one shown and spoken: Talk cuts a long answer at a sentence end.
    answer = r.content ?? spoken(got);
    body.innerHTML = (talk ? doc(answer) : live(got)) + doneLine({ secs: r.secs, tps: r.tps, out_tokens: r.tokens }, n);
    if (!talk && !talking && $('readaloud').checked) readOut(answer);
    await loadChats();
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
  return answer;
}

// ---------- dictate (mic) and talk (waveform), as on the phone: offline, on this computer ----------
// The phone's silence rule (voice/silence.ts): judged against the room's own quiet level, sampled every ~100 ms.
const VOICE_SILENCE = { riseDb: 15, quietRiseDb: 8, quietMs: 1500, maxMs: 30000, noSpeechMs: 8000 };
function silenceDetector(o = VOICE_SILENCE) {
  let startAt = null, heard = false, quietSince = null;
  const recent = [];
  const detect = (db, atMs) => {
    startAt ??= atMs;
    recent.push(Math.max(db, -90));
    if (recent.length > 50) recent.shift();
    const sorted = [...recent].sort((a, b) => a - b);
    const floor = sorted[Math.min(4, sorted.length - 1)];
    if (sorted[sorted.length - 1] > floor + o.riseDb) heard = true;
    if (atMs - startAt >= o.maxMs) return heard ? 'done' : 'no-speech';
    if (!heard) return atMs - startAt < o.noSpeechMs ? 'listening' : 'no-speech';
    if (db >= floor + o.quietRiseDb) { quietSince = null; return 'listening'; }
    quietSince ??= atMs;
    return atMs - quietSince >= o.quietMs ? 'done' : 'listening';
  };
  // For the live words: whether the sound being judged now is speech.
  detect.speaking = () => heard && quietSince === null;
  return detect;
}

// 16 kHz mono 16-bit WAV, what the speech model reads.
function wav16k(samples) {
  const b = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const str = (o, s) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); b.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVEfmt ');
  b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, 16000, true);
  b.setUint32(28, 32000, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); str(36, 'data'); b.setUint32(40, samples.length * 2, true);
  samples.forEach((v, i) => b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v)) * 0x7fff, true));
  return new Uint8Array(b.buffer);
}

// Records until stop() is called or, with onLevel, until it says the turn is over. Resolves to the WAV bytes.
// shortcut: Linux WebKitGTK keeps the microphone off in web views by default, so dictate and talk may not start there;
// record in Rust (cpal) if Linux users need them.
async function record(onLevel, onSound) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(stream);
  const node = ctx.createScriptProcessor(4096, 1, 1);
  const chunks = [];
  let finish;
  const done = new Promise((r) => (finish = r));
  node.onaudioprocess = (e) => {
    const x = e.inputBuffer.getChannelData(0);
    chunks.push(new Float32Array(x));
    let sum = 0;
    for (const v of x) sum += v * v;
    const db = 20 * Math.log10(Math.sqrt(sum / x.length) || 1e-8);
    const said = onLevel?.(db, performance.now());
    onSound?.(db, chunks.length);
    if (said && said !== 'listening') finish(said);
  };
  src.connect(node);
  node.connect(ctx.destination);
  const stop = () => finish('done');
  const wavP = done.then(async (how) => {
    node.disconnect();
    src.disconnect();
    for (const t of stream.getTracks()) t.stop();
    const rate = ctx.sampleRate;
    await ctx.close();
    return how === 'no-speech' ? null : encode(chunks, rate);
  });
  return { stop, wav: wavP, soFar: () => encode(chunks.slice(), ctx.sampleRate) };
}
async function encode(chunks, rate) {
  const all = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  if (all.length < rate / 4) return null;
  const off = new OfflineAudioContext(1, Math.ceil((all.length * 16000) / rate), 16000);
  const buf = off.createBuffer(1, all.length, rate);
  buf.copyToChannel(all, 0);
  const s = off.createBufferSource();
  s.buffer = buf;
  s.connect(off.destination);
  s.start();
  return wav16k((await off.startRendering()).getChannelData(0));
}

// ---------- voice models and voices (Model page) ----------
const SPEECH_KINDS = [['speech-tiny', 'Whisper tiny', 'Fastest, mishears more', 104e6], ['speech', 'Whisper base', 'Best balance', 161e6], ['speech-small', 'Whisper small', 'Hears better, slower', 375e6], ['speech-turbo', 'Whisper large turbo', 'Hears best, needs a fast computer', 1037e6]];
// The same ten voices as the phone; the first is the owner's pick.
const VOICES = [6, 5, 7, 8, 9, 0, 1, 2, 3, 4].map((sid) => [sid, sid < 5 ? `Woman ${sid + 1}` : sid === 6 ? 'Monk' : `Man ${sid - 4}`]);
const speechPick = () => localStorage.getItem('monk.speech') ?? 'speech';
const voicePick = () => Number(localStorage.getItem('monk.voice') ?? 6);
let voiceBusy = false;
async function drawVoiceModels() {
  const { have, voice } = await invoke('voice_state');
  const using = have.includes(speechPick()) ? speechPick() : ['speech', 'speech-turbo', 'speech-small', 'speech-tiny'].find((k) => have.includes(k));
  $('vmodels').replaceChildren(
    ...SPEECH_KINDS.map(([kind, name, about, bytes]) => {
      const on = have.includes(kind);
      return modelRow(name, `${about} · ${on ? 'On this computer' : bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`}`, [
        button(kind === using ? 'In use' : on ? 'Use' : 'Download', kind === using, async () => {
          if (!on && !(await getVoiceFile(kind, name))) return;
          localStorage.setItem('monk.speech', kind);
          drawVoiceModels();
        }, voiceBusy || kind === using),
        ...(on ? [button('Delete', true, async () => {
          if (!(await ask(`Delete ${name}?`, 'You can download it again later. Dictate and Talk need at least one of these.', 'Delete'))) return;
          await invoke('voice_delete', { kind }).catch((e) => ($('vmnote').textContent = String(e)));
          drawVoiceModels();
        }, voiceBusy)] : []),
      ]);
    }),
  );
  $('voices').replaceChildren(
    ...VOICES.map(([sid, name]) => {
      const b = button(name, sid !== voicePick(), async () => {
        if (!voice && !(await getVoiceFile('voice', "Monk AI's voice"))) return;
        localStorage.setItem('monk.voice', sid);
        drawVoiceModels();
        const bytes = await invoke('speak', { text: 'Hi, this is how I sound.', sid }).catch(() => null);
        if (!bytes || sid !== voicePick()) return;
        const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
        const a = new Audio(url);
        a.onended = () => URL.revokeObjectURL(url);
        a.play().catch(() => {});
      }, voiceBusy);
      b.setAttribute('aria-pressed', String(sid === voicePick()));
      return b;
    }),
  );
}
async function getVoiceFile(kind, name) {
  voiceBusy = true;
  drawVoiceModels();
  const off = await listen('download', (e) => { if (e.payload.id === `voice-${kind}`) $('vmnote').textContent = `Downloading ${name}… ${Math.floor((100 * e.payload.got) / (e.payload.total || 1))}%`; });
  try {
    await invoke('voice_get', { kind });
    $('vmnote').textContent = 'These turn your speech into text, on this computer.';
    return true;
  } catch (e) {
    $('vmnote').textContent = String(e);
    return false;
  } finally {
    off();
    voiceBusy = false;
    drawVoiceModels();
  }
}

const vnote = (t) => ($('vnote').textContent = t);
const hear = (wav) => invoke('transcribe', wav, { headers: { 'x-lang': navigator.language || 'en', 'x-speech': speechPick() } });

// The speech model (and for Talk, Monk's voice) downloads once, after a yes.
async function voiceReady(kinds) {
  const st = await invoke('voice_state');
  const need = kinds.filter((k) => !st[k]);
  if (!need.length) return true;
  const what = need.map((k) => (k === 'speech' ? 'the speech model (about 160 MB)' : "Monk's voice (about 145 MB)")).join(' and ');
  if (!(await ask('Download for voice?', `Monk AI needs ${what} to hear you${need.includes('voice') ? ' and speak' : ''}, once. It runs on this computer; nothing you say leaves it.`, 'Download'))) return false;
  for (const k of need) {
    const off = await listen('download', (e) => { if (e.payload.id === `voice-${k}`) vnote(`Downloading ${k === 'speech' ? 'speech model' : 'voice'}… ${Math.floor((100 * e.payload.got) / (e.payload.total || 1))}%`); });
    try {
      await invoke('voice_get', { kind: k });
    } catch (e) {
      off();
      vnote('');
      showErr(String(e));
      return false;
    }
    off();
  }
  vnote('');
  return true;
}

function micError(e) {
  showErr(e?.name === 'NotAllowedError' ? 'Monk AI may not use the microphone. Allow it in your computer\'s privacy settings.' : 'The microphone could not start.');
}

// Dictate: tap to start, tap again to stop; what was said goes into the message box.
let dictating = null;
$('mic').onclick = async () => {
  if (dictating) return dictating.stop();
  if (!(await voiceReady(['speech']))) return;
  try {
    dictating = await record();
  } catch (e) {
    return micError(e);
  }
  $('mic').classList.add('live');
  $('mic').setAttribute('aria-pressed', 'true');
  vnote('Listening… tap the mic to stop.');
  const wav = await dictating.wav;
  dictating = null;
  $('mic').classList.remove('live');
  $('mic').setAttribute('aria-pressed', 'false');
  if (!wav) return vnote('');
  vnote('Writing down what you said…');
  try {
    const said = await hear(wav);
    if (said) {
      $('text').value = [$('text').value.trim(), said].filter(Boolean).join(' ');
      grow();
      $('text').focus();
    }
  } catch (e) {
    showErr(String(e));
  }
  vnote('');
};

// Read replies aloud (Voice page): one reply at a time.
let reading = null;
async function readOut(text) {
  reading?.stop();
  reading = await speaker();
  reading.done(text);
}

// Talk: listen, answer, speak, and listen again, until the waveform is tapped again.
let talking = false;
let talkRun = 0; // goes up on every start and stop, so an old loop ends itself
let listening = null;
let voice = null;
const heardBox = caption($('heard'));
function drawTalk() {
  $('talk').classList.toggle('live', talking);
  $('talk').setAttribute('aria-pressed', String(talking));
  $('mic').disabled = talking;
}

// One spoken turn. The capsule shows at once and fills with words while you speak. Resolves to what was said, or null
// when nothing was heard.
async function hearTurn(run) {
  const detect = silenceDetector();
  let samples = 0, loud = 0;
  heardBox.show();
  const rec = await record(detect, (db, n) => {
    samples = n;
    // The level too: someone who talks at once leaves the detector no quiet to compare with.
    if (detect.speaking() || db > -40) loud = n;
    heardBox.level(Math.max(0, Math.min(1, (db + 55) / 40)));
  });
  // Stopped while the microphone was opening.
  if (run !== talkRun) { rec.stop(); return null; }
  listening = rec;
  let ended = false;
  let pass = null; // { upTo, text }: the newest live pass, finished or not
  let before = '';
  // One transcription at a time, over the sound so far.
  (async () => {
    while (!ended) {
      await new Promise((r) => setTimeout(r, 500));
      if (ended || !loud || samples === pass?.upTo) continue;
      pass = { upTo: samples, text: rec.soFar().then((w) => (w ? hear(w) : '')).catch(() => '') };
      const text = await pass.text;
      if (ended || !text) continue;
      heardBox.words(settle(before, text));
      before = text;
    }
  })();
  const wav = await rec.wav;
  ended = true;
  if (run !== talkRun) return null;
  listening = null;
  heardBox.level(0);
  if (!wav) return null;
  // A pass that already heard all the speech is the final text: no second transcription. An older one is not waited for.
  const said = (pass?.upTo > loud ? await pass.text : '') || (await hear(wav));
  if (said && run === talkRun) heardBox.words({ sure: said, maybe: '' });
  return said;
}

$('talk').onclick = async () => {
  if (talking) {
    talking = false;
    talkRun++;
    listening?.stop();
    listening = null;
    voice?.stop();
    heardBox.hide();
    if (chatBusy) invoke('chat_stop');
    drawTalk();
    return vnote('');
  }
  if (!(await voiceReady(['speech', 'voice'])) || talking) return;
  talking = true;
  const run = ++talkRun;
  reading?.stop();
  drawTalk();
  while (run === talkRun) {
    vnote('Listening…');
    let said;
    try {
      said = await hearTurn(run);
    } catch (e) {
      if (run !== talkRun) break;
      if (e?.name) micError(e);
      else showErr(String(e));
      break;
    }
    if (run !== talkRun) break;
    if (said === null) { vnote('I did not hear anything.'); break; }
    if (!said) continue;
    vnote('Thinking…');
    voice = await speaker(() => { heardBox.hide(); vnote('Speaking… tap the waveform to end.'); });
    if (run !== talkRun) break;
    const answer = await send(said, voice);
    if (answer == null || run !== talkRun) break;
    await voice.done(answer);
  }
  // Stopped, and perhaps started again: the screen is no longer this loop's.
  if (run !== talkRun) return;
  talkRun++;
  voice?.stop();
  heardBox.hide();
  talking = false;
  drawTalk();
  if (!$('vnote').textContent.startsWith('I did not')) vnote('');
};

// ---------- the pages of pages.js ----------
pages.init({ esc, ICONS, mark, logo, ask, showErr, showPage, showTab, pickAgent, openChat, status: () => lastStatus, agents: () => agents, agent: agentOf });
pages.setupHome();
pages.setupVoice();
pages.setupMemory();
pages.setupAgents();
pages.setupMemo();
pages.setupCapsule();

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
setInterval(() => !chatBusy && (loadChats(), loadAgents(), tab === 'agents' && pages.syncAgents()), 15000);
