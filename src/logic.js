// The parts of the pages that are only arithmetic and text, ported from the phone so both count the same way:
// usage/ranges.ts, agent/agendaDays.ts, agent/noteLines.ts, voice/live.ts and voice/monkSpeech.ts.
// Checked by tests/logic.test.mjs (node tests/logic.test.mjs).

// ---------- usage ----------
export const RANGES = [['all', 'All time'], ['year', 'Year'], ['month', 'Month'], ['week', 'Week']];
export const dayKey = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const midnight = (ms, plus = 0) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + plus).getTime();
};
const daysBetween = (a, b) => Math.round((b - a) / 86_400_000);
const long = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });

// The first day a range covers: the last 7 days, 30 days, 12 months, or since the first day used.
export function firstDay(range, rows, now) {
  if (range === 'week') return midnight(now, -6);
  if (range === 'month') return midnight(now, -29);
  const n = new Date(now);
  if (range === 'year') return new Date(n.getFullYear(), n.getMonth() - 11, 1).getTime();
  const first = rows.reduce((a, r) => (a === null || r.day < a ? r.day : a), null);
  const week = midnight(now, -6);
  const from = first ? new Date(`${first}T00:00`).getTime() : week;
  return from < week ? from : week;
}
export const inRange = (rows, range, now) => {
  const from = dayKey(firstDay(range, rows, now));
  return rows.filter((r) => r.day >= from);
};
// One entry per day, week or month from the start of the range to today, empty ones included.
export function buckets(rows, range, now) {
  const from = firstDay(range, rows, now);
  const today = midnight(now);
  const days = daysBetween(from, today) + 1;
  const step = range === 'year' ? 'month' : days <= 31 ? 'day' : days <= 183 ? 'week' : 'month';
  const list = [];
  if (step === 'month') {
    const d = new Date(from);
    d.setDate(1);
    for (; d.getTime() <= today; d.setMonth(d.getMonth() + 1)) {
      const month = d.toLocaleDateString('en-US', { month: 'long' });
      list.push({ key: dayKey(d), name: days > 366 ? `${month} ${d.getFullYear()}` : month, axis: month, tokens: 0 });
    }
  } else {
    const size = step === 'week' ? 7 : 1;
    const n = Math.ceil(days / size);
    for (let i = 0; i < n; i++) {
      const d = midnight(now, 1 - (n - i) * size);
      const day = range === 'week' || n <= 7 ? new Date(d).toLocaleDateString('en-US', { weekday: 'long' }) : long(d);
      list.push({ key: dayKey(d), name: step === 'week' ? `Week of ${long(d)}` : day, axis: step === 'week' ? long(d) : day, tokens: 0 });
    }
  }
  for (const r of rows) {
    let k = list.length - 1;
    while (k >= 0 && list[k].key > r.day) k--;
    if (k >= 0) list[k].tokens += r.tokens;
  }
  return { step, list };
}
export function shares(rows) {
  const by = new Map();
  for (const r of rows) by.set(r.model, (by.get(r.model) ?? 0) + r.tokens);
  const total = [...by.values()].reduce((a, b) => a + b, 0);
  return [...by].filter(([, n]) => n > 0).map(([model, tokens]) => ({ model, tokens, share: tokens / total })).sort((a, b) => b.tokens - a.tokens);
}
// Round steps for the token axis; the last one is at or above the tallest bar.
export function axis(max) {
  if (!(max > 0)) return [0, 1000];
  const q = max / 3;
  const k = 10 ** Math.floor(Math.log10(q));
  const step = Math.max(1, ([1, 2, 2.5, 5, 10].find((m) => m * k >= q - 1e-9) ?? 10) * k);
  return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, i) => Math.round(i * step));
}
export const short = (n) => {
  const cut = (x) => String(Math.round(x * 10) / 10);
  return n >= 999_950 ? `${cut(n / 1e6)}M` : n >= 1000 ? `${cut(n / 1e3)}k` : String(Math.round(n));
};

// ---------- agenda ----------
// The next day a repeating reminder goes off, at its own time of day.
export function nextTime(first, repeat, from) {
  if (!repeat || first >= from) return first;
  const f = new Date(first);
  for (let i = 0; i < 63; i++) {
    const d = new Date(midnight(from, i));
    d.setHours(f.getHours(), f.getMinutes(), 0, 0);
    const on = repeat === 'daily' || (repeat === 'weekdays' && d.getDay() % 6 !== 0) || (repeat === 'weekly' && d.getDay() === f.getDay()) || (repeat === 'monthly' && d.getDate() === f.getDate());
    if (on && d.getTime() >= from) return d.getTime();
  }
  return first;
}
// One card per day, and a line for the free days between them.
export function agendaParts(rows, now) {
  const items = rows.map((x) => (x.repeat ? { ...x, at: nextTime(x.at, x.repeat, now) } : x)).sort((a, b) => a.at - b.at);
  const cards = [];
  for (const x of items) {
    const day = Math.max(midnight(now), midnight(x.at));
    if (cards.at(-1)?.day !== day) {
      const d = new Date(day);
      const today = day === midnight(now);
      const label = today ? 'Today' : d.toLocaleDateString('en-US', { weekday: 'short' }) + (day >= midnight(now, 7) ? `, ${d.toLocaleDateString('en-US', { month: 'short' })}` : '');
      cards.push({ day, date: d.getDate(), label, today, items: [] });
    }
    cards.at(-1).items.push(x);
  }
  const name = (ms) => (ms === midnight(now) ? 'Today' : ms === midnight(now, 1) ? 'Tomorrow' : new Date(ms).toLocaleDateString('en-US', { weekday: 'long' }));
  const out = [];
  let next = 0;
  for (const card of cards) {
    const gap = [];
    while (midnight(now, next) < card.day && gap.length < 8) gap.push(midnight(now, next++));
    while (midnight(now, next) < card.day) next++;
    next++;
    if (gap.length) out.push({ free: gap.length === 1 ? `${name(gap[0])} is free` : gap.length === 2 ? `${name(gap[0])} and ${name(gap[1])} are free` : `Free until ${card.day < midnight(now, 7) ? name(card.day) : long(card.day)}` });
    out.push({ card });
  }
  return out;
}

// ---------- notes: a checklist line is "[ ] item" or "[x] item" ----------
const BOX = /^\[( |x)\] ?/;
export const itemsOf = (body) => body.split('\n').flatMap((l, line) => (BOX.test(l) ? [{ line, text: l.replace(BOX, ''), done: l.startsWith('[x]') }] : []));
// Changes one row, or takes it out with null.
export function setItem(body, line, change) {
  const lines = body.split('\n');
  const item = itemsOf(body).find((i) => i.line === line);
  if (!item) return body;
  if (change === null) lines.splice(line, 1);
  else lines[line] = `[${(change.done ?? item.done) ? 'x' : ' '}] ${(change.text ?? item.text).replace(/\n/g, ' ')}`;
  return lines.join('\n');
}

// ---------- Talk ----------
// sure = two passes in a row agree on it; maybe = heard once. Whisper's end marks wait for the final text.
export function settle(before, now) {
  const bare = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const old = before.split(/\s+/).map(bare);
  const words = now.replace(/[\s.…?!,]+$/, '').split(/\s+/).filter(Boolean);
  let n = 0;
  while (n < words.length && bare(words[n]) === old[n]) n++;
  return { sure: words.slice(0, n).join(' '), maybe: words.slice(n).join(' ') };
}
// The newest words that fit the capsule's two lines.
export function newest({ sure, maybe }, most = 56) {
  const s = sure.split(' ').filter(Boolean);
  const m = maybe.split(' ').filter(Boolean);
  let cut = false;
  while ([...s, ...m].join(' ').length > most && s.length + m.length > 1) {
    (s.length ? s : m).shift();
    cut = true;
  }
  if (cut) (s.length ? s : m)[0] = `…${(s.length ? s : m)[0]}`;
  return { sure: s.join(' '), maybe: m.join(' ') };
}
// A markdown reply as plain words. Half-written code blocks are left out.
export const speakable = (t) => t.replace(/```[\s\S]*?```/g, ' (code) ').replace(/```[\s\S]*$/, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s{0,3}(#{1,6}|[-*+]|\d+[.)]|>)\s+/gm, '').replace(/[*_`~]/g, '').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
export const sentences = (t) => (t.match(/[^\n]+?(?:[.!?]+(?=\s|$)|(?=\n)|$)/g) ?? []).map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s));
// A long first sentence is cut at its first comma, or before "and" or "but", so speaking starts sooner. The earlier of
// the two, so the cut does not move when a comma is written after an "and" has already been spoken up to.
function firstAtComma([first, ...rest]) {
  const ends = [/^.{12,}?[,;:](?= )/, /^.{30,}?(?= (?:and|but|because|so) )/].map((re) => first?.match(re)?.[0].length).filter(Boolean);
  const cut = ends.length ? Math.min(...ends) : 0;
  return cut ? [first.slice(0, cut), first.slice(cut + 1), ...rest].filter(Boolean) : [first, ...rest].filter(Boolean);
}
// What can be spoken of a reply so far. While it is still being written the last piece is not finished, except that
// the first sentence may go as soon as its comma cut is written.
export function speakParts(text, done) {
  const all = firstAtComma(sentences(speakable(text)));
  return done ? all : all.slice(0, -1);
}

// Model settings, as on the phone (llm/tuning.ts): only changed values are saved, one set per model. The usual context
// is 8k here, 4k on the phone.
export const DEFAULT_TUNING = { context: 8192, temperature: 0.8, topP: 0.95, topK: 40, minP: 0.05, repeat: 1, same: false };
export const tuningOf = (all, name) => ({ ...DEFAULT_TUNING, ...all[name] });
export function withTuning(all, name, t) {
  const changed = Object.fromEntries(Object.keys(DEFAULT_TUNING).filter((k) => t[k] !== DEFAULT_TUNING[k]).map((k) => [k, t[k]]));
  const { [name]: _, ...rest } = all;
  return Object.keys(changed).length ? { ...rest, [name]: changed } : rest;
}
// n_predict -1: no limit on an answer, as on the phone.
export const samplingOf = (t) => ({ n_predict: -1, temperature: t.temperature, top_p: t.topP, top_k: t.topK, min_p: t.minP, penalty_repeat: t.repeat, seed: t.same ? 42 : -1 });
