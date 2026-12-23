// The redesigned pages, ported from the phone (2026-12-22): Settings home, Usage, Voice, Web search, Memory,
// Agents / Notes / Agenda, the Daily Memo and the download capsule. main.js hands in what they share with the chat.
import { face, lookOf } from './face.js';
import { RANGES, agendaParts, axis, buckets, dayKey, inRange, itemsOf, setItem, shares, short } from './logic.js';

const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (id) => document.getElementById(id);
const read = (key, or) => {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? or;
  } catch {
    return or;
  }
};
const save = (key, v) => localStorage.setItem(key, JSON.stringify(v));
let app; // { esc, ICONS, mark, logo, ask, showErr, showPage, showTab, pickAgent, openChat, status, chats }
export const init = (ctx) => (app = ctx);
const esc = (s) => app.esc(s);
const failed = (e) => app.showErr(String(e));
const clock = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const shortDay = (ms) => {
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86_400_000);
  return days <= 0 ? 'Today' : days === 1 ? 'Yesterday' : new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

// The phone's muted accents (ui/Panel.tsx) and hood colours (ui/faceAssets.ts).
const MILD = { violet: '#9b8fd6', amber: '#d2b072', blue: '#86a5d4', green: '#7fb89a', lilac: '#ae98cf', rose: '#cf9aa3', sky: '#8fbdd0' };
const HOOD = { grey: '#6E6E74', red: '#C2413F', orange: '#C9561A', gold: '#B9822A', green: '#3F8F4E', teal: '#167E74', blue: '#2F4FB8', purple: '#6B3FA0', pink: '#B23A86', white: '#D8D8DE' };
export const hue = (agent) => (agent ? HOOD[lookOf(agent).color] : '#8A8A92');

// ---------- usage ----------
const TINTS = [MILD.violet, MILD.green, MILD.blue, MILD.amber, MILD.rose, MILD.sky, MILD.lilac];
const UNDER = { all: 'tokens, all time', year: 'tokens this year', month: 'tokens this month', week: 'tokens this week' };
let range = 'all';
let picked = null;
let cardRange = 'all';
let usage = []; // { day, model, tokens }

async function loadUsage() {
  const s = app.status();
  // Deleted models are left out, as on the phone. Before the first status nothing is known to be deleted.
  const here = s && new Set([...s.models.filter((m) => m.downloaded).map((m) => m.name), ...s.imported.map((m) => m.name)]);
  usage = (await invoke('usage_list')).filter((r) => !here || here.has(r.model)).map((r) => ({ day: dayKey(r.at), model: String(r.model), tokens: Number(r.tokens) || 0 }));
}
// A model keeps its colour in every range, so colours come from the all-time order.
const tintOf = (model) => TINTS[Math.max(0, shares(usage).findIndex((m) => m.model === model)) % TINTS.length];

function sparkline(values) {
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => `${(i / Math.max(1, values.length - 1)) * 200},${52 - (v / max) * 48}`).join(' ');
  return `<svg class="spark" viewBox="0 0 200 56" preserveAspectRatio="none" aria-hidden="true"><polygon points="0,56 ${pts} 200,56" /><polyline points="${pts}" vector-effect="non-scaling-stroke" /></svg>`;
}

function drawUsageCard() {
  const shown = inRange(usage, cardRange, Date.now());
  const { list } = buckets(shown, cardRange, Date.now());
  const total = shown.reduce((n, r) => n + r.tokens, 0);
  $('u-total').textContent = short(total);
  $('u-line').innerHTML = sparkline(list.map((b) => b.tokens));
  $('u-open').setAttribute('aria-label', `Usage, ${short(total)} tokens. Opens the Usage page`);
}

const segs = (items, on, label) => `<div class="seg" role="tablist" aria-label="${label}">${items.map(([k, t]) => `<button role="tab" aria-selected="${k === on}" data-seg="${k}">${t}</button>`).join('')}</div>`;

export async function drawUsage() {
  await loadUsage();
  const now = Date.now();
  const shown = inRange(usage, range, now);
  const models = shares(shown);
  const one = models.find((m) => m.model === picked) ?? null;
  const total = shown.reduce((n, r) => n + r.tokens, 0);
  let at = 0;
  const arcs = models
    .map((m) => {
      const gap = models.length > 1 ? 0.35 : 0;
      const arc = `<circle r="44" cx="50" cy="50" pathLength="100" data-model="${esc(m.model)}" stroke="${tintOf(m.model)}" stroke-dasharray="${Math.max(0.3, m.share * 100 - gap)} 100" stroke-dashoffset="${-at}" opacity="${one && one !== m ? 0.18 : 1}" />`;
      at += m.share * 100;
      return arc;
    })
    .join('');
  // "All time" starts on the first day anything ran, whichever model is picked, so the bars never jump.
  const { step, list } = buckets(shown, range, now);
  const mine = one ? buckets([...shown.filter((r) => r.model === one.model), ...shown.slice(0, 1).map((r) => ({ ...r, tokens: 0 }))], range, now).list : list;
  const ticks = axis(Math.max(0, ...mine.map((b) => b.tokens)));
  const top = ticks.at(-1);
  const every = Math.max(1, Math.ceil(mine.length / 6));
  const title = `${one ? `${one.model} tokens` : 'Tokens'} by ${step}`;
  $('usage-root').innerHTML =
    segs(RANGES, range, 'Time shown') +
    `<div class="ring"><svg viewBox="0 0 100 100" role="img" aria-label="${esc(models.map((m) => `${m.model} ${Math.round(m.share * 100)}%`).join(', ') || 'No tokens yet')}"><circle class="track" r="44" cx="50" cy="50" />${arcs}</svg>
      <div>${one ? app.logo(one.model) : ''}<b>${short(one ? one.tokens : total)}</b><span>${one ? `${esc(one.model)} · ${Math.max(1, Math.round(one.share * 100))}%` : UNDER[range]}</span></div></div>` +
    (models.length ? '' : `<p class="foot mid-text">${range === 'all' ? 'Chat with Monk AI and it shows up here.' : 'Nothing in this time.'}</p>`) +
    `<div class="mpills">${models.map((m) => `<button class="glass" data-model="${esc(m.model)}" aria-pressed="${m === one}" style="--c:${tintOf(m.model)}">${app.logo(m.model, true)}<span>${esc(m.model)}</span></button>`).join('')}</div>` +
    `<div class="glass bars"><b id="bar-say">${esc(title)}</b><div class="plot"><div class="yaxis">${[...ticks].reverse().map((t) => `<span>${short(t)}</span>`).join('')}</div>
      <div class="cols">${mine.map((b) => `<i tabindex="0" style="--h:${(b.tokens / top) * 100}%;--c:${one ? tintOf(one.model) : MILD.violet}" data-say="${esc(`${b.name}: ${short(b.tokens)} tokens`)}" aria-label="${esc(`${b.name}: ${short(b.tokens)} tokens`)}"></i>`).join('')}</div></div>
      <div class="xaxis">${mine.filter((_, i) => i % every === 0).map((b) => `<span>${esc(b.axis)}</span>`).join('')}</div></div>
    <p class="foot">Counts the tokens of every reply made on this computer. Deleted models are left out. Delete synced data clears it.</p>`;
  const root = $('usage-root');
  for (const b of root.querySelectorAll('[data-seg]')) b.onclick = () => { range = b.dataset.seg; drawUsage(); };
  for (const b of root.querySelectorAll('[data-model]')) b.onclick = () => { picked = picked === b.dataset.model ? null : b.dataset.model; drawUsage(); };
  for (const b of root.querySelectorAll('[data-say]')) {
    b.onpointerenter = b.onfocus = () => ($('bar-say').textContent = b.dataset.say);
    b.onpointerleave = b.onblur = () => ($('bar-say').textContent = title);
  }
}

// ---------- Settings home ----------
export async function drawHome() {
  const s = app.status();
  await loadUsage();
  drawUsageCard();
  const [voice, web, away, vault, login] = await Promise.all([invoke('voice_state'), invoke('web_get'), invoke('away_mode'), invoke('vault_folder'), invoke('autostart')]);
  const about = s?.imported?.find((i) => i.name === s.model)?.about;
  $('hero-logo').innerHTML = app.logo(s?.model ?? '', false, about);
  $('hero-name').textContent = s?.loading ? 'Loading the model…' : (s?.model ?? 'No model yet');
  $('hero-sub').textContent = s?.model ? 'Ready · runs offline' : 'Pick one to start chatting';
  $('hero-go').textContent = s?.model ? 'Switch' : 'Pick';
  $('t-voice').textContent = voice.speech ? 'Ready' : 'Off';
  $('t-web').textContent = web.providers.find((p) => p.id === web.provider)?.name ?? 'Off';
  $('t-pair').textContent = 'Show the code';
  $('t-away').textContent = away.on ? 'On' : 'Off';
  $('t-vault').textContent = vault ? 'Shared' : 'No folder';
  $('t-start').textContent = login ? 'Starts itself' : 'Start by hand';
  drawMemoBox();
}
export function setupHome() {
  $('u-range').innerHTML = RANGES.map(([k, t]) => `<option value="${k}">${t}</option>`).join('');
  $('u-range').onchange = () => { cardRange = $('u-range').value; drawUsageCard(); };
}

// ---------- voice ----------
const VOICE_FILES = { speech: ['Voice input', '160 MB', 'mic'], voice: ['Monk AI’s voice', '145 MB', 'wave'] };
const downloading = {}; // kind -> percent
export async function drawVoice() {
  // This page is about the two standard files; the other speech models are on the Model page.
  const { have } = await invoke('voice_state');
  const st = Object.fromEntries(have.map((k) => [k, true]));
  for (const [kind, [title, size, icon]] of Object.entries(VOICE_FILES)) {
    const pct = downloading[kind];
    const row = $(`v-${kind}`);
    row.innerHTML = `<span class="tic${st[kind] || pct !== undefined ? '' : ' dim'}">${app.ICONS[icon]}</span><div class="rt"><b>${title}</b><span>${pct !== undefined ? `Downloading… ${pct}%` : st[kind] ? `<i class="dot"></i> Ready · ${size}` : `${size} download`}</span>${pct !== undefined ? `<progress max="100" value="${pct}" aria-label="${title} download"></progress>` : ''}</div>`;
    if (pct !== undefined) continue;
    const b = document.createElement('button');
    b.className = st[kind] ? 'btn ghost danger' : 'btn';
    b.textContent = st[kind] ? 'Delete' : 'Download';
    b.setAttribute('aria-label', `${b.textContent} ${title}`);
    b.onclick = () => (st[kind] ? deleteVoice(kind, title) : getVoice(kind));
    row.append(b);
  }
}
async function getVoice(kind) {
  downloading[kind] = 0;
  drawVoice();
  const off = await listen('download', (e) => {
    if (e.payload.id !== `voice-${kind}`) return;
    const pct = Math.floor((100 * e.payload.got) / (e.payload.total || 1));
    if (pct !== downloading[kind]) { downloading[kind] = pct; drawVoice(); }
  });
  await invoke('voice_get', { kind }).catch(failedOn('v-note'));
  off();
  delete downloading[kind];
  drawVoice();
}
const failedOn = (id) => (e) => ($(id).textContent = String(e));
async function deleteVoice(kind, title) {
  if (!(await app.ask(`Delete ${title}?`, kind === 'speech' ? 'Dictate and Talk stop working until you download it again.' : 'Replies are read in your computer’s own voice until you download it again.', 'Delete'))) return;
  await invoke('voice_delete', { kind }).catch(failedOn('v-note'));
  drawVoice();
}
export function setupVoice() {
  $('readaloud').checked = read('monk.readAloud', false);
  $('readaloud').onchange = () => save('monk.readAloud', $('readaloud').checked);
}

// ---------- web search: one service at a time, opening on the one in use ----------
const SERVICE = { parallel: ['#9a9aa4', 'parallel.svg'], firecrawl: ['#ff6a2b', 'firecrawl-color.svg'], brave: ['#fb542b', 'brave-color.svg'], tavily: ['#5b8def', 'tavily-color.svg'], exa: ['#9a9aa4', 'exa.svg'], you: ['#6a78f2', 'you-color.svg'] };
let web = null;
let at = null;
let changing = false;
let onSaved = () => {};
export async function drawWeb(state, saved) {
  web = state;
  onSaved = saved;
  // Each visit opens on the service in use.
  at = Math.max(0, web.providers.findIndex((p) => p.id === web.provider));
  changing = false;
  await drawService();
}
async function drawService(error = '') {
  const p = web.providers[at];
  if (!p) return;
  const has = web.provider === p.id;
  const [color, file] = SERVICE[p.id] ?? ['#9a9aa4', ''];
  const tail = has && !changing ? await invoke('web_key_tail') : '';
  const side = (k, label) => {
    const q = web.providers[k];
    return q ? `<button class="side" data-go="${k}" aria-label="${label}: ${esc(q.name)}" title="${esc(q.name)}"><img src="logos/${SERVICE[q.id]?.[1]}" alt="" data-logo="${esc(q.id)}"></button>` : '<span class="side"></span>';
  };
  const root = $('web-root');
  root.style.setProperty('--c', color);
  root.innerHTML =
    `<div class="carousel">${side(at - 1, 'Previous')}<span class="big"><img src="logos/${file}" alt="" data-logo="${esc(p.id)}"></span>${side(at + 1, 'Next')}</div>
    <div class="dots" aria-hidden="true">${web.providers.map((_, i) => `<i${i === at ? ' class="on"' : ''}></i>`).join('')}</div>
    <h2>${esc(p.name)}</h2><p class="foot mid-text">${has ? 'In use' : 'No key yet'}</p>` +
    (has && !changing
      ? `<div class="wash keycard"><div class="sec">Your key</div><b>•••• •••• ${esc(tail || '••••')}</b><div class="acts"><button class="btn ghost" id="web-change">Change</button><button class="btn ghost" data-url="${esc(p.keyPage)}">Credits</button><button class="btn ghost danger" id="web-clear">Remove</button></div></div>
         <div class="grp"><div class="row"><div class="rt"><b>Sent to ${esc(p.name)}</b><span>Your search words, with this key</span></div></div><div class="row"><div class="rt"><b>Stays on this computer</b><span>Your chats, memories and files</span></div></div></div>`
      : `<form class="keybox" id="web-form"><input class="field" id="web-key" type="password" placeholder="Paste your ${esc(p.name)} API key" aria-label="${esc(p.name)} API key" autocomplete="off" spellcheck="false">
         <div class="acts">${has ? '<button type="button" class="btn ghost" id="web-cancel">Cancel</button>' : `<button type="button" class="btn ghost" data-url="${esc(p.keyPage)}">Get a key</button>`}<button class="btn" id="web-save">Save key</button></div>
         <p class="foot">${web.provider && !has ? 'Saving a key here replaces the one in use. ' : ''}The key stays in this computer’s secure store and is never synced. With a key, the globe button in chat lets Monk AI search when it needs current facts. Only the search words go out.</p></form>`) +
    `<p class="foot mid-text bad" role="alert">${esc(error)}</p>`;
  for (const b of root.querySelectorAll('[data-go]')) b.onclick = () => { at = Number(b.dataset.go); changing = false; drawService(); };
  for (const b of root.querySelectorAll('[data-url]')) b.onclick = () => openUrl(b.dataset.url);
  if ($('web-change')) $('web-change').onclick = () => { changing = true; drawService(); };
  if ($('web-cancel')) $('web-cancel').onclick = () => { changing = false; drawService(); };
  if ($('web-clear')) $('web-clear').onclick = async () => {
    if (!(await app.ask(`Remove your ${p.name} key?`, 'Web search stops until you add a key.', 'Remove'))) return;
    await invoke('web_clear');
    await onSaved(false);
    web = await invoke('web_get');
    drawService();
  };
  if ($('web-form')) $('web-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await invoke('web_set', { provider: p.id, key: $('web-key').value });
    } catch (err) {
      return drawService(String(err));
    }
    await onSaved(true);
    web = await invoke('web_get');
    changing = false;
    drawService();
  };
}
export const openUrl = (url) => /^https?:\/\//i.test(url) && invoke('plugin:opener|open_url', { url }).catch(failed);

// ---------- memory: one box that takes the colour, count and name of the topic ----------
const TOPICS = [['about-you', 'About you', MILD.violet, '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-5 4-7 8-7s7 2 8 7"/>'], ['preferences', 'Preferences', MILD.amber, '<path d="M12 20s-8-5-8-11a4.5 4.5 0 0 1 8-3 4.5 4.5 0 0 1 8 3c0 6-8 11-8 11z"/>'], ['people', 'People', MILD.rose, '<path d="M12 3l2.7 5.7 6.3.8-4.6 4.3 1.2 6.2-5.6-3.1-5.6 3.1 1.2-6.2L3 9.5l6.3-.8z"/>'], ['work', 'Work', MILD.blue, '<rect x="3" y="8" width="18" height="12" rx="2"/><path d="M9 8V5h6v3"/>'], ['other', 'Other', MILD.green, '<path d="M12 3c1 6 3 8 9 9-6 1-8 3-9 9-1-6-3-8-9-9 6-1 8-3 9-9z"/>']];
const icon = (d, s = 22) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
let facts = [];
let topic = null; // opens on the topic learned last
let draft = null;
export async function loadMemory() {
  facts = await invoke('memory_list');
  topic ??= facts.length ? topicOf(facts[0]) : 'about-you';
  drawMemory();
}
const topicOf = (m) => (TOPICS.some((t) => t[0] === m.category) ? m.category : 'other');
function drawMemory() {
  const [, name, color] = TOPICS.find((t) => t[0] === topic);
  const mine = facts.filter((m) => topicOf(m) === topic);
  const root = $('mem-root');
  root.style.setProperty('--c', color);
  const sub = (m) => [m.created_at ? shortDay(m.created_at) : '', m.assistant_id ? `only ${app.agent(m.assistant_id)?.name ?? 'an agent'} knows` : ''].filter(Boolean).join(' · ');
  root.innerHTML =
    `<div class="wash membox"><span class="bigmark">${app.mark(190)}</span><p><b>${mine.length}</b><span>of ${facts.length}<br>remembered</span></p><h2>${name}</h2></div>
    <div class="topics" role="tablist" aria-label="Topics">${TOPICS.map(([k, t, c, d]) => `<button role="tab" aria-selected="${k === topic}" aria-label="${t}" title="${t}" data-topic="${k}" style="--c:${c}"${draft ? ' disabled' : ''}><span>${icon(d, 24)}</span></button>`).join('')}</div>` +
    (draft
      ? `<form class="wash editor" id="mem-form"><textarea id="mem-fact" maxlength="120" rows="2" placeholder="For example: I’m vegetarian" aria-label="Fact">${esc(draft.fact)}</textarea>
         <div class="chiprow" role="radiogroup" aria-label="Topic">${TOPICS.map(([k, t, c]) => `<button type="button" role="radio" aria-checked="${k === draft.category}" data-cat="${k}" style="--c:${c}">${t}</button>`).join('')}</div>
         <div class="acts">${draft.id ? '<button type="button" class="btn ghost danger" id="mem-forget">Forget</button>' : ''}<span class="gap"></span><button type="button" class="btn ghost" id="mem-cancel">Cancel</button><button class="btn">Save</button></div></form>`
      : '') +
    (mine.some((m) => m.id !== draft?.id) ? `<div class="glass factlist">${mine.filter((m) => m.id !== draft?.id).map((m) => `<button data-fact="${esc(m.id)}"${draft ? ' disabled' : ''}><b>${esc(m.fact)}</b><span>${esc(sub(m))}</span></button>`).join('')}</div>` : draft ? '' : `<p class="foot mid-text">${facts.length ? 'Nothing here yet.' : 'Nothing yet. Add a fact, or tell Monk AI about yourself on your phone.'}</p>`);
  for (const b of root.querySelectorAll('[data-topic]')) b.onclick = () => { topic = b.dataset.topic; drawMemory(); root.querySelector(`[data-topic="${topic}"]`).focus(); };
  for (const b of root.querySelectorAll('[data-fact]')) b.onclick = () => { const m = facts.find((x) => x.id === b.dataset.fact); draft = { id: m.id, fact: m.fact, category: topicOf(m) }; drawMemory(); };
  if (!draft) return;
  const box = $('mem-fact');
  box.focus();
  box.oninput = () => (draft.fact = box.value);
  box.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('mem-form').requestSubmit(); } };
  for (const b of root.querySelectorAll('[data-cat]')) b.onclick = () => { draft.category = b.dataset.cat; drawMemory(); };
  $('mem-cancel').onclick = () => { draft = null; drawMemory(); };
  if (draft.id) $('mem-forget').onclick = async () => {
    if (!(await app.ask('Forget this?', 'It is removed here and on your phone.', 'Forget'))) return;
    await invoke('memory_delete', { id: draft.id }).catch(failed);
    draft = null;
    loadMemory();
  };
  $('mem-form').onsubmit = async (e) => {
    e.preventDefault();
    const fact = draft.fact.trim();
    if (!fact) return;
    try {
      await invoke('synced_save', { table: 'memories', id: draft.id ?? null, data: { fact, category: draft.category } });
    } catch (err) {
      return failed(err);
    }
    // A fact moved to another topic: follow it there.
    topic = draft.category;
    draft = null;
    loadMemory();
  };
}
export function setupMemory() {
  $('mem-add').onclick = () => { if (draft) return; draft = { fact: '', category: topic ?? 'about-you' }; drawMemory(); };
}

// ---------- the Agents tab: agents, notes, agenda ----------
const BLURB = { 'starter-writer': 'Drafts, edits, keeps your voice', 'starter-researcher': 'Digs in, compares sources, cites', 'starter-tutor': 'Explains anything step by step', 'starter-coder': 'Writes, reads and fixes code', 'starter-planner': 'Breaks goals into steps and dates', 'starter-coach': 'Builds habits, keeps you going' };
const SUBTABS = [['agents', 'Agents', MILD.violet], ['notes', 'Notes', MILD.amber], ['agenda', 'Agenda', MILD.blue]];
let sub = 'agents';
let notes = [];
let find = '';
let note = null; // the note being read or edited; no id means a new one
export async function drawAgents(open) {
  if (open) {
    if (note?.id && note.checklist) await saveNote().catch(failed);
    sub = open;
    note = null;
  }
  const tabs = $('agtabs');
  tabs.innerHTML = SUBTABS.map(([k, t, c]) => `<button role="tab" aria-selected="${k === sub}" data-sub="${k}" style="--c:${c}">${t}</button>`).join('');
  for (const b of tabs.querySelectorAll('[data-sub]')) b.onclick = () => { drawAgents(b.dataset.sub); tabs.querySelector(`[data-sub="${sub}"]`)?.focus(); };
  $('ag-add').classList.toggle('hidden', sub !== 'notes' || !!note);
  if (sub === 'agents') return drawAgentCards();
  if (sub === 'agenda') return drawAgenda();
  notes = (await invoke('synced_list', { table: 'notes' })).sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || (b.created_at ?? 0) - (a.created_at ?? 0));
  if (note) return drawNote();
  drawNotes();
}
function drawAgentCards() {
  const agents = app.agents();
  const starters = Object.keys(BLURB).flatMap((id) => agents.filter((a) => a.id === id));
  const mine = agents.filter((a) => !(a.id in BLURB));
  const card = (a, small, title) => `<button class="wash acard" data-agent="${esc(a?.id ?? '')}" style="--c:${hue(a)}"><span class="af">${a ? face(a, 112) : app.mark(84)}</span>${small ? `<small>${small}</small>` : ''}<b>${esc(title)}</b></button>`;
  $('ag-root').innerHTML =
    `<div class="agrid">${card(null, 'Your own AI, with your memories', 'Monk AI')}${starters.map((a) => card(a, BLURB[a.id].split(',')[0], a.name)).join('')}${mine.map((a) => card(a, 'Made by you', a.name)).join('')}</div>
    <p class="foot">Pick one to start a chat with it. Agents are made and edited on your phone.</p>`;
  for (const b of $('ag-root').querySelectorAll('[data-agent]')) b.onclick = () => { app.showTab('chat'); app.pickAgent(b.dataset.agent || null); };
}
function drawNotes() {
  const root = $('ag-root');
  root.innerHTML = (notes.length ? '<label class="srch find"><input id="note-find" placeholder="Find a note" aria-label="Find a note" autocomplete="off"></label>' : '<p class="foot">No notes yet. Add one here, or ask for one on your phone.</p>') + '<div id="note-list"></div>';
  if (!notes.length) return;
  $('note-find').value = find;
  $('note-find').oninput = () => { find = $('note-find').value; listNotes(); };
  listNotes();
}
function listNotes() {
  const q = find.trim().toLowerCase();
  const hits = q ? notes.filter((n) => `${n.title}\n${n.body}`.toLowerCase().includes(q)) : notes;
  const colors = [MILD.amber, MILD.green, MILD.blue, MILD.violet, MILD.rose, MILD.sky];
  const lists = hits.filter((n) => n.checklist);
  const texts = hits.filter((n) => !n.checklist);
  const pin = (n) => (n.pinned ? '<span class="pin" role="img" aria-label="Pinned">★</span>' : '');
  $('note-list').innerHTML =
    (q && !hits.length ? '<p class="foot">No note says that.</p>' : '') +
    (lists.length ? `<h3>Lists</h3><div class="lists">${lists.map((n) => { const items = itemsOf(n.body ?? ''); const done = items.filter((i) => i.done).length; return `<button class="wash" data-note="${esc(n.id)}" style="--c:${colors[notes.filter((x) => x.checklist).indexOf(n) % colors.length]}"><b>${esc(n.title)}${pin(n)}</b><span>${done} of ${items.length}</span><progress max="${items.length || 1}" value="${done}"></progress></button>`; }).join('')}</div>` : '') +
    (texts.length ? `<h3>Notes</h3>${texts.map((n) => `<button class="glass note" data-note="${esc(n.id)}"><span class="nh"><b>${pin(n)}${esc(n.title)}</b><small>${shortDay(n.updated_at)}</small></span><span>${esc(n.body?.trim())}</span></button>`).join('')}` : '');
  for (const b of $('note-list').querySelectorAll('[data-note]')) b.onclick = () => { const n = notes.find((x) => x.id === b.dataset.note); note = { id: n.id, title: n.title, body: n.body ?? '', checklist: !!n.checklist, pinned: !!n.pinned }; $('ag-add').classList.add('hidden'); drawNote(); };
}
async function saveNote() {
  const data = { title: note.title.trim() || 'Untitled', body: note.body, pinned: note.pinned ? 1 : 0, checklist: note.checklist ? 1 : 0 };
  const was = notes.find((n) => n.id === note.id);
  // Unchanged notes are not written again, so they do not look edited on the phone.
  if (!was || ['title', 'body', 'pinned', 'checklist'].some((k) => was[k] !== data[k])) await invoke('synced_save', { table: 'notes', id: note.id, data });
}
async function closeNote(keep) {
  try {
    if (keep) await saveNote();
  } catch (e) {
    return failed(e);
  }
  note = null;
  drawAgents();
}
function drawNote() {
  const root = $('ag-root');
  // Ticks are kept: leaving a list that exists saves it.
  const keeps = !!note.id && note.checklist;
  const items = note.checklist ? itemsOf(note.body) : [];
  root.innerHTML =
    `<div class="noteed"><div class="acts"><button class="btn ghost" id="n-back">${keeps ? 'Back' : 'Cancel'}</button><span class="gap"></span>
      ${note.id ? `<button class="btn ghost" id="n-pin" aria-pressed="${note.pinned}">${note.pinned ? 'Unpin' : 'Pin'}</button><button class="btn ghost danger" id="n-del">Delete</button>` : ''}<button class="btn" id="n-save">Save</button></div>
    <input id="n-title" placeholder="Title" aria-label="Title">` +
    (note.checklist
      ? `<div class="glass checks">${items.map((i) => `<div class="check${i.done ? ' done' : ''}"><input type="checkbox" data-tick="${i.line}"${i.done ? ' checked' : ''} aria-label="${esc(i.text)}"><input data-text="${i.line}" value="${esc(i.text)}" aria-label="Item"><button class="ib" data-drop="${i.line}" aria-label="Remove ${esc(i.text)}">${app.ICONS.x}</button></div>`).join('')}<form class="check" id="n-new"><span>+</span><input id="n-add" placeholder="Add an item" aria-label="Add an item" autocomplete="off"></form></div>`
      : '<textarea id="n-body" placeholder="Write here" aria-label="Note text"></textarea>') +
    '</div>';
  $('n-title').value = note.title;
  $('n-title').oninput = () => (note.title = $('n-title').value);
  if ($('n-body')) {
    $('n-body').value = note.body;
    $('n-body').oninput = () => (note.body = $('n-body').value);
  }
  const addTyped = () => {
    const t = $('n-add')?.value.trim();
    if (t) note.body = [note.body, `[ ] ${t}`].filter(Boolean).join('\n');
    return !!t;
  };
  if ($('n-new')) $('n-new').onsubmit = (e) => { e.preventDefault(); if (addTyped()) { drawNote(); $('n-add').focus(); } };
  for (const c of root.querySelectorAll('[data-tick]')) c.onchange = () => { note.body = setItem(note.body, +c.dataset.tick, { done: c.checked }); drawNote(); };
  for (const c of root.querySelectorAll('[data-text]')) c.oninput = () => (note.body = setItem(note.body, +c.dataset.text, { text: c.value }));
  for (const b of root.querySelectorAll('[data-drop]')) b.onclick = () => { note.body = setItem(note.body, +b.dataset.drop, null); drawNote(); };
  $('n-back').onclick = () => { if (keeps) addTyped(); closeNote(keeps); };
  $('n-save').onclick = () => { addTyped(); closeNote(true); };
  if (note.id) {
    $('n-pin').onclick = () => { note.pinned = !note.pinned; drawNote(); };
    $('n-del').onclick = async () => {
      if (!(await app.ask('Delete this note?', 'It is removed here and on your phone. It cannot be brought back.', 'Delete'))) return;
      await invoke('synced_delete', { table: 'notes', id: note.id }).catch(failed);
      closeNote(false);
    };
  }
}
export function setupAgents() {
  $('ag-add').onclick = () => { note = { id: null, title: '', body: '', checklist: false, pinned: false }; $('ag-add').classList.add('hidden'); drawNote(); };
}

async function agendaRows() {
  const [reminders, events] = await Promise.all([invoke('synced_list', { table: 'reminders' }), invoke('synced_list', { table: 'events' })]);
  const now = Date.now();
  return [
    // A repeating reminder stays on the agenda after its first time.
    ...reminders.filter((r) => !r.done && (r.due_at >= now || r.repeat)).map((r) => ({ id: r.id, table: 'reminders', title: r.text, at: r.due_at, repeat: r.repeat || '' })),
    ...events.filter((e) => (e.ends_at ?? e.starts_at) >= now).map((e) => ({ id: e.id, table: 'events', title: e.title, at: e.starts_at, repeat: '' })),
  ];
}
async function drawAgenda() {
  const rows = await agendaRows();
  const item = (x) => `<div class="ev" style="--c:${x.table === 'events' ? MILD.blue : MILD.amber}"><b>${esc(x.title)}</b>${x.repeat ? '<span title="Repeats" role="img" aria-label="Repeats">↻</span>' : ''}<span>${clock(x.at)}</span>
    ${x.table === 'reminders' ? `<button data-done="${esc(x.id)}" aria-label="Done: ${esc(x.title)}" title="Done">✓</button>` : ''}<button data-gone="${esc(x.id)}" data-table="${x.table}" aria-label="Delete: ${esc(x.title)}" title="Delete">×</button></div>`;
  $('ag-root').innerHTML =
    (rows.length ? '' : '<p class="foot">Nothing coming up. Ask your phone: “Remind me to call mom tomorrow at 9”.</p>') +
    agendaParts(rows, Date.now())
      .map((p) => (p.free ? `<div class="free">${esc(p.free)}</div>` : `<div class="glass day${p.card.today ? ' today' : ''}"><div class="date" role="heading" aria-level="3" aria-label="${esc(new Date(p.card.day).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }))}"><b>${p.card.date}</b><span>${p.card.label}</span></div><div class="evs">${p.card.items.map(item).join('')}</div></div>`))
      .join('');
  for (const b of $('ag-root').querySelectorAll('[data-done]')) b.onclick = async () => { await invoke('synced_save', { table: 'reminders', id: b.dataset.done, data: { done: 1 } }).catch(failed); drawAgenda(); };
  for (const b of $('ag-root').querySelectorAll('[data-gone]')) b.onclick = async () => {
    if (!(await app.ask('Delete this?', 'It is removed here and on your phone.', 'Delete'))) return;
    await invoke('synced_delete', { table: b.dataset.table, id: b.dataset.gone }).catch(failed);
    drawAgenda();
  };
}
// What the phone sent since the page was drawn. Not while a note is open or being searched.
export const syncAgents = () => !note && !$('ag-root').contains(document.activeElement) && drawAgents();

// ---------- Daily Memo: built from what is on this computer, plus news with the user's own search key ----------
const PIECES = { day: ['My day', MILD.blue, 'Your reminders and events, in order.'], chats: ['Unfinished chats', MILD.violet, 'One chat you left halfway.'], news: ['News', MILD.sky, 'Headlines on the topics you pick.'] };
const memo = () => ({ pieces: ['day', 'chats'], topics: [], on: false, time: '08:00', ...read('monk.memo', {}) });
const setMemo = (change) => save('monk.memo', { ...memo(), ...change });
function drawMemoBox() {
  const m = memo();
  $('t-memo').textContent = m.on ? `Comes at ${new Date(`2026-01-01T${m.time}`).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })} while Monk AI runs` : 'Your day on one page';
}

// What is still ahead today; from 5 PM on, when nothing is left, it looks at tomorrow.
async function dayLine() {
  const now = new Date();
  const end = (days) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).getTime();
  const all = agendaParts(await agendaRows(), now.getTime()).flatMap((p) => p.card?.items ?? []);
  let items = all.filter((x) => x.at < end(1));
  const tomorrow = !items.length && now.getHours() >= 17;
  if (tomorrow) items = all.filter((x) => x.at >= end(1) && x.at < end(2));
  if (!items.length) return { title: tomorrow ? 'Nothing tomorrow' : 'Nothing on your agenda', sub: tomorrow ? 'And nothing left today' : 'The day is yours' };
  return { title: items[0].title, sub: `${tomorrow ? 'Tomorrow, ' : ''}${clock(items[0].at)}${items.length > 1 ? `, then ${items.length - 1} more` : ''}` };
}
// Left halfway: the last word was yours, or Monk AI asked you something. From the last 7 days, not the last hour.
async function unfinishedChat() {
  const [msgs, chats] = await Promise.all([invoke('synced_list', { table: 'messages' }), invoke('chat_list')]);
  const last = new Map();
  for (const m of msgs) if ((m.role === 'user' || m.role === 'assistant') && !(last.get(m.conversation_id)?.created_at >= m.created_at)) last.set(m.conversation_id, m);
  const now = Date.now();
  const hit = [...last.values()]
    .filter((m) => m.created_at >= now - 7 * 86_400_000 && m.created_at <= now - 3_600_000 && (m.role === 'user' || /\?["'”’)*_\s]*$/.test(m.content)))
    .sort((a, b) => b.created_at - a.created_at)
    .map((m) => chats.find((c) => c.id === m.conversation_id))
    .find(Boolean);
  return hit ?? null;
}
// Searches spend the user's own credit, so a day never takes more than five; with more topics they take turns.
function topicsFor(topics) {
  if (topics.length <= 5) return topics;
  const d = new Date();
  const from = ((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000) * 5) % topics.length;
  return Array.from({ length: 5 }, (_, i) => topics[(from + i) % topics.length]);
}
// The first result that is a story, not a site's front page or a section page.
function story(topic, results, taken) {
  for (const r of results) {
    let u;
    try {
      u = new URL(r.url);
    } catch {
      continue;
    }
    const tail = u.pathname.split('/').filter(Boolean).at(-1) ?? '';
    if (!/^https?:$/.test(u.protocol) || tail.length < 14 || taken.has(r.url) || !r.title.trim()) continue;
    taken.add(r.url);
    const cut = r.title.replace(/\s+[|–—-]\s+[^|–—]{2,40}$/, '').trim();
    return { topic, title: cut.length >= 20 ? cut : r.title.trim(), url: r.url, host: u.host.replace(/^www\./, '') };
  }
  return null;
}
const searching = new Map(); // topic -> search under way, so a redraw does not pay twice
const newsToday = () => {
  const day = dayKey(Date.now());
  const saved = read('monk.news', null);
  return saved?.day === day ? saved : { day, searches: 0, stories: {} };
};
function searchTopic(topic) {
  const day = newsToday();
  if (day.searches >= 5) return null;
  // Counted before it is asked: a failed search may still cost credit.
  save('monk.news', { ...day, searches: day.searches + 1 });
  const date = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const found = invoke('news_search', { topic, date }).then((results) => {
    const now = newsToday();
    const taken = new Set(Object.values(now.stories).map((s) => s?.url));
    save('monk.news', { ...now, stories: { ...now.stories, [topic]: story(topic, results, taken) } });
  });
  searching.set(topic, found);
  found.finally(() => searching.delete(topic)).catch(() => {});
  return found;
}
async function news(topics) {
  const todays = topicsFor(topics);
  const asked = todays.filter((t) => !(t in newsToday().stories)).map((t) => searching.get(t) ?? searchTopic(t)).filter(Boolean);
  const answers = await Promise.allSettled(asked);
  const stories = todays.flatMap((t) => newsToday().stories[t] ?? []);
  const failed = answers.find((a) => a.status === 'rejected');
  if (!stories.length && failed) throw failed.reason;
  return stories;
}

let memoRun = 0;
export async function drawMemo() {
  const run = ++memoRun;
  const m = memo();
  $('memo-date').textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  $('memo-set').innerHTML =
    Object.entries(PIECES).map(([k, [name, , what]]) => `<label class="row"><div class="rt"><b>${name}</b><span>${what}</span></div><input type="checkbox" class="tg" data-piece="${k}"${m.pieces.includes(k) ? ' checked' : ''}></label>`).join('') +
    `<label class="row"><div class="rt"><b>Tell me when it is ready</b><span>A notification once a day, while Monk AI runs.</span></div><input type="time" id="memo-time" value="${esc(m.time)}" aria-label="Time"><input type="checkbox" class="tg" id="memo-on" aria-label="Daily notification"${m.on ? ' checked' : ''}></label>`;
  for (const c of $('memo-set').querySelectorAll('[data-piece]')) c.onchange = () => { setMemo({ pieces: Object.keys(PIECES).filter((k) => $('memo-set').querySelector(`[data-piece="${k}"]`).checked) }); drawMemo(); };
  $('memo-on').onchange = () => setMemo({ on: $('memo-on').checked });
  $('memo-time').onchange = () => $('memo-time').value && setMemo({ time: $('memo-time').value });

  $('memo-topics').classList.toggle('hidden', !m.pieces.includes('news'));
  $('topic-chips').innerHTML = m.topics.map((t, i) => `<div class="fchip"><span>${esc(t)}</span><button data-topic="${i}" aria-label="Remove ${esc(t)}">×</button></div>`).join('');
  for (const b of $('topic-chips').querySelectorAll('[data-topic]')) b.onclick = () => { setMemo({ topics: memo().topics.filter((_, i) => i !== +b.dataset.topic) }); drawMemo(); };

  const card = (color, line, attr = '') => `<${attr ? 'button' : 'div'} class="wash mcardline" style="--c:${color}" ${attr}><b>${esc(line.title)}</b><span>${esc(line.sub)}</span></${attr ? 'button' : 'div'}>`;
  const cards = {};
  const paint = () => {
    if (run !== memoRun) return;
    $('memo-line').innerHTML = ['day', 'chats', 'news'].map((k) => cards[k] ?? '').join('') || '<p class="foot">Nothing in it yet. Turn something on above.</p>';
    for (const b of $('memo-line').querySelectorAll('[data-open]')) b.onclick = () => (b.dataset.open === 'agenda' ? (app.showTab('agents'), drawAgents('agenda')) : app.openChat(b.dataset.open));
    for (const b of $('memo-line').querySelectorAll('[data-url]')) b.onclick = () => openUrl(b.dataset.url);
    for (const b of $('memo-line').querySelectorAll('[data-web]')) b.onclick = () => app.showPage('web');
  };
  if (m.pieces.includes('day')) cards.day = card(PIECES.day[1], await dayLine(), 'data-open="agenda"');
  if (m.pieces.includes('chats')) {
    const chat = await unfinishedChat();
    if (chat) cards.chats = card(PIECES.chats[1], { title: chat.title, sub: 'Left halfway. Pick it up?' }, `data-open="${esc(chat.id)}"`);
  }
  const wantsNews = m.pieces.includes('news') && m.topics.length;
  if (wantsNews) cards.news = card(PIECES.news[1], { title: 'News', sub: 'Looking for headlines…' });
  paint();
  if (!wantsNews) return;
  if (!(await invoke('web_get')).provider) cards.news = card(PIECES.news[1], { title: 'News needs a web search key', sub: 'Click to add one' }, 'data-web="1"');
  else {
    try {
      const stories = await news(m.topics);
      cards.news = stories.length ? stories.map((s) => card(PIECES.news[1], { title: s.title, sub: `${s.topic} · ${s.host}` }, `data-url="${esc(s.url)}"`)).join('') : card(PIECES.news[1], { title: 'No headlines today', sub: m.topics.join(', ') });
    } catch (e) {
      cards.news = card(PIECES.news[1], { title: 'Could not get the news', sub: String(e) });
    }
  }
  paint();
}
export function setupMemo() {
  $('topic-form').onsubmit = (e) => {
    e.preventDefault();
    const t = $('topic-new').value.trim().slice(0, 60);
    const topics = memo().topics;
    if (!t || topics.includes(t)) return;
    setMemo({ topics: [...topics, t] });
    $('topic-new').value = '';
    drawMemo();
  };
  // The daily notification. The window stays alive in the tray, so a check each minute is enough.
  setInterval(async () => {
    const m = memo();
    const now = new Date();
    const due = new Date(`${dayKey(now)}T${m.time}`);
    // Up to two hours late (the computer was asleep), never twice a day.
    if (!m.on || now < due || now - due > 7_200_000 || localStorage.getItem('monk.memoSent') === dayKey(now)) return;
    localStorage.setItem('monk.memoSent', dayKey(now));
    const line = m.pieces.includes('day') ? await dayLine() : null;
    invoke('plugin:notification|notify', { options: { title: 'Daily Memo', body: line ? `${line.title}. ${line.sub}` : 'Open Monk AI to see it.' } }).catch(() => {});
  }, 60_000);
}

// ---------- the model download, as a capsule under the chat's header ----------
export function setupCapsule() {
  let timer;
  listen('download', (e) => {
    const { id, got, total } = e.payload;
    if (String(id).startsWith('voice-')) return;
    const box = $('capsule');
    const pct = total ? Math.min(100, Math.floor((100 * got) / total)) : 0;
    const done = total && got >= total;
    box.classList.remove('hidden');
    box.style.setProperty('--pct', `${done ? 0 : pct}%`);
    $('capsule-title').textContent = done ? 'Model ready' : 'Downloading the model';
    $('capsule-pct').textContent = done ? '✓' : `${pct}%`;
    box.setAttribute('aria-label', done ? 'Model downloaded' : `Downloading the model, ${pct}%. Opens the Model page`);
    // Progress that stops (done, or a failed download) takes the capsule away; the Model page says what happened.
    clearTimeout(timer);
    timer = setTimeout(() => box.classList.add('hidden'), done ? 5000 : 30_000);
  });
  $('capsule').onclick = () => app.showPage('model');
}
