// Keeps the download pages of both apps current. Runs every day in GitHub Actions (.github/workflows/models.yml):
// asks Hugging Face what each trusted maker has published, picks the newest model of each line and size, pins it to one
// commit and its exact file size, and writes models.json. Both apps read that file; models.json is also the copy the
// desktop app ships with.
//
// base.json: models tested by hand. They always stay. Everything else is found here and marked "auto".
// A new model design ("arch") only gets in once an app version that can run it is listed in ENGINES.
//
// Run: node catalog/update.mjs          Check without the network: node catalog/update.mjs --check
import fs from 'node:fs';
import assert from 'node:assert/strict';

const HERE = new URL('.', import.meta.url);
const read = (f) => JSON.parse(fs.readFileSync(new URL(f, HERE), 'utf8'));
const API = 'https://huggingface.co/api/models';
const MIN_DOWNLOADS = 3000;
const MAX_BYTES = 12e9;
// Older models than this are no longer "latest"; tested ones in base.json stay.
const MAX_AGE_MS = 550 * 24 * 3600 * 1000;
// The biggest iPhone has 12 GB and the app lets a model use 55% of it.
const PHONE_MEMORY = 6.6e9;

// Which app version can run a model design. Add a row when an app ships a newer engine.
const SAME = ['llama', 'qwen2', 'qwen3', 'qwen3vl', 'qwen35', 'gemma3', 'gemma3n', 'gemma4', 'lfm2', 'lfm3', 'granite', 'granitehybrid', 'mistral3', 'nemotron_h', 'phi3', 'smollm3'];
export const ENGINES = {
  phone: [{ version: '1.2.0', archs: SAME }],
  desktop: [{ version: '0.11.0', archs: [...SAME, 'lfm2moe', 'minicpm'] }],
};

// One line per model line. `re` captures the size, so the newest model of every size is kept.
// Only the makers' own repos and the llama.cpp team's (ggml-org) are read.
export const LINES = [
  { orgs: ['Qwen', 'ggml-org'], re: /^Qwen[\d.]+-([\d.]+B)-GGUF$/, tags: ['thinking'] },
  { orgs: ['Qwen', 'ggml-org'], re: /^Qwen[\d.]+-VL-([\d.]+B)(?:-Instruct)?-GGUF$/, tags: ['vision'] },
  { orgs: ['google', 'ggml-org'], re: /^gemma-[\d.]+n?-(E?[\d.]+B)-it(?:-qat-q4_0-gguf|-GGUF)$/, tags: ['vision'], maker: 'gemma' },
  { orgs: ['mistralai'], re: /^Ministral-\d+-([\d.]+B)-Instruct-\d+-GGUF$/, tags: [] },
  { orgs: ['mistralai'], re: /^Ministral-\d+-([\d.]+B)-Reasoning-\d+-GGUF$/, tags: ['thinking'] },
  { orgs: ['LiquidAI'], re: /^LFM[\d.]+-([\d.]+B)(?:-Instruct)?-GGUF$/, tags: [] },
  { orgs: ['LiquidAI'], re: /^LFM[\d.]+-VL-([\d.]+B)-GGUF$/, tags: ['vision'] },
  { orgs: ['ibm-granite'], re: /^granite-[\d.]+-([\d.]+b)(?:-instruct)?-GGUF$/, tags: [] },
  { orgs: ['ibm-granite'], re: /^granite-vision-[\d.]+-([\d.]+b)-GGUF$/, tags: ['vision'] },
  { orgs: ['NousResearch'], re: /^Hermes-\d+(?:-[\w.]+)?-([\d.]+B)-GGUF$/, tags: [] },
  { orgs: ['openbmb'], re: /^MiniCPM[\d.]+-([\d.]+B)-GGUF$/, tags: [] },
  { orgs: ['openbmb'], re: /^MiniCPM-V-[\d._]+-([\d.]+B)-gguf$/, tags: ['vision'] },
  { orgs: ['microsoft'], re: /^Phi-[\d.]+-(mini|small)(?:-instruct)?-gguf$/i, tags: [] },
  { orgs: ['HuggingFaceTB', 'ggml-org'], re: /^SmolLM\d+-([\d.]+B)(?:-Instruct)?-GGUF$/, tags: ['thinking'] },
  { orgs: ['HuggingFaceTB', 'ggml-org'], re: /^SmolVLM\d+-([\d.]+B)-Instruct-GGUF$/, tags: ['vision'] },
];

const LICENSES = { 'apache-2.0': 'Apache-2.0', mit: 'MIT', gemma: 'Gemma Terms of Use', 'llama3': 'Llama 3 Community License', 'llama3.1': 'Llama 3.1 Community License', 'llama3.2': 'Llama 3.2 Community License' };
const NAMED = { 'lfm1.0': 'LFM Open License v1.0' };
// Null when the licence is unknown or bars commercial use: such a model never gets in.
export const licenseOf = (card = {}) => LICENSES[card.license] ?? (card.license === 'other' ? NAMED[card.license_name] ?? null : null);

export const nameOf = (repo) =>
  repo
    .replace(/-gguf$/i, '')
    .replace(/-qat-q4_0/i, '')
    .replace(/-(it|instruct)(?=-|$)/gi, '')
    .replace(/-25\d\d$|-26\d\d$/, '')
    .replace(/^gemma/, 'Gemma')
    .replace(/^granite/, 'Granite')
    .replace(/-vision-/, ' Vision ')
    .replace(/(\d)b$/, '$1B')
    .replace(/_/g, '.')
    .replace(/-(?!VL)/g, ' ')
    .replace(/(MiniCPM|LFM[\d.]+|Qwen[\d.]+) ?-?(VL?) /, '$1-$2 ');

export function pickFiles(files, vision) {
  const main = files.filter((f) => /\.gguf$/i.test(f.rfilename) && !/mmproj|(^|[/_-])(mtp|dspark|draft|imatrix)|thinking\/|-of-\d+/i.test(f.rfilename) && !f.rfilename.includes('/'));
  const model = main.find((f) => /Q4_K_M\.gguf$/i.test(f.rfilename)) ?? main.find((f) => /q4_0/i.test(f.rfilename)) ?? main.find((f) => /Q8_0\.gguf$/i.test(f.rfilename));
  if (!model) return null;
  if (!vision) return { model };
  const proj = files.filter((f) => /mmproj/i.test(f.rfilename) && /\.gguf$/i.test(f.rfilename) && !f.rfilename.includes('/'));
  const mmproj = proj.find((f) => /Q8_0/i.test(f.rfilename)) ?? proj.find((f) => !/4x/i.test(f.rfilename));
  return mmproj ? { model, mmproj } : null;
}

const appsFor = (arch, need) => {
  const apps = {};
  for (const [app, rows] of Object.entries(ENGINES)) {
    const row = rows.find((r) => r.archs.includes(arch));
    if (row && (app !== 'phone' || need <= PHONE_MEMORY)) apps[app] = row.version;
  }
  return apps;
};

export function entryFor(info, line, size) {
  const repo = info.id.split('/')[1];
  const license = licenseOf(info.cardData);
  const files = pickFiles(info.siblings ?? [], line.tags.includes('vision'));
  if (!license || !files || !/^[0-9a-f]{40}$/.test(info.sha) || !(files.model.size > 1e8) || files.model.size > MAX_BYTES) return null;
  const at = (f) => `https://huggingface.co/${info.id}/resolve/${info.sha}/${f.rfilename}`;
  const total = files.model.size + (files.mmproj?.size ?? 0);
  const need = Math.ceil((total * 1.2 + 3e8) / 1e6) * 1e6;
  const apps = appsFor(info.gguf?.architecture, need);
  if (!Object.keys(apps).length) return null;
  const name = nameOf(repo);
  // The model's own chat template says whether it can think first; the name does not always.
  const thinks = /enable_thinking/.test(info.gguf?.chat_template ?? '');
  const tags = [...new Set([...line.tags, ...(thinks ? ['thinking'] : [])])];
  const quant = files.model.rfilename.match(/q(\d)/i)[1];
  const id = `${name.toLowerCase().replace(/[^a-z0-9.]+/g, '-')}-q${quant}`;
  return {
    id,
    name,
    tier: files.model.size < 1.2e9 ? 'fast' : files.model.size < 2.4e9 ? 'balanced' : 'smart',
    fileBytes: files.model.size,
    requiredMemoryBytes: need,
    license,
    contextTokens: 4096,
    url: at(files.model),
    ...(tags.length ? { tags } : {}),
    ...(files.mmproj ? { mmproj: { fileName: `${id}.mmproj.gguf`, url: at(files.mmproj), fileBytes: files.mmproj.size } } : {}),
    auto: true,
    added: info.createdAt.slice(0, 10),
    apps,
  };
}

// The newest repo of every line and size.
export function newest(repos) {
  const best = new Map();
  for (const line of LINES)
    for (const r of repos) {
      const [org, repo] = r.id.split('/');
      const m = line.orgs.includes(org) && repo.match(line.re);
      if (!m || r.gated || r.downloads < MIN_DOWNLOADS || Date.now() - Date.parse(r.createdAt) > MAX_AGE_MS) continue;
      const key = `${LINES.indexOf(line)}|${m[1].toLowerCase()}`;
      if (!best.has(key) || best.get(key).r.createdAt < r.createdAt) best.set(key, { r, line, size: m[1] });
    }
  return [...best.values()];
}

// Every maker here has a logo in both apps (the phone's makerOf, the desktop's LOGOS). A new maker gets its logo first.
const HAS_LOGO = /^(qwen|gemma|llama|deepseek|phi|smol|lfm|ministral|mistral|nemotron|granite|hermes|bonsai|minicpm)/;

// What the apps insist on too: they refuse an entry that breaks any of this.
export function check(models) {
  const ids = new Set();
  for (const m of models) {
    assert.match(m.id, /^[a-z0-9][a-z0-9.-]{1,60}$/, m.id);
    assert(!ids.has(m.id), `twice: ${m.id}`);
    ids.add(m.id);
    assert.match(m.id, HAS_LOGO, `no logo for ${m.id}`);
    for (const f of [m, m.mmproj].filter(Boolean)) {
      assert.match(f.url, /^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/[0-9a-f]{40}\/[\w.-]+\.gguf$/, f.url);
      assert(Number.isInteger(f.fileBytes) && f.fileBytes > 0, m.id);
    }
    assert(m.name && m.license && m.requiredMemoryBytes > m.fileBytes && Object.keys(m.apps).length, m.id);
  }
}

async function get(url) {
  for (let k = 0; ; k++) {
    const r = await fetch(url, { signal: AbortSignal.timeout(30_000) }).catch((e) => ({ ok: false, status: String(e) }));
    if (r.ok) return r.json();
    if (k === 2) throw new Error(`${r.status} ${url}`);
    await new Promise((x) => setTimeout(x, 2000 * (k + 1)));
  }
}

async function main() {
  const orgs = [...new Set(LINES.flatMap((l) => l.orgs))];
  // Any maker that cannot be read stops the run, so a bad day never empties the list.
  const lists = await Promise.all(orgs.map((o) => get(`${API}?author=${o}&filter=gguf&sort=createdAt&direction=-1&limit=300&expand[]=downloads&expand[]=createdAt&expand[]=gated`)));
  const picks = newest(lists.flat());
  const infos = await Promise.all(picks.map((p) => get(`${API}/${p.r.id}?blobs=true&expand[]=gguf&expand[]=siblings&expand[]=sha&expand[]=cardData&expand[]=createdAt`)));
  const base = read('base.json');
  const have = new Set(base.flatMap((m) => [m.id, m.name, m.url.split('/').slice(3, 5).join('/').toLowerCase()]));
  const auto = picks
    .map((p, i) => entryFor(infos[i], p.line, p.size))
    .filter((e) => e && !have.has(e.id) && !have.has(e.name) && !have.has(e.url.split('/').slice(3, 5).join('/').toLowerCase()))
    .sort((a, b) => (a.added < b.added ? 1 : a.added > b.added ? -1 : a.id < b.id ? -1 : 1));
  // A model someone may have downloaded stays known after a newer one takes its place; only its card goes.
  const before = fs.existsSync(new URL('models.json', HERE)) ? read('models.json').models : [];
  const now = new Set([...base, ...auto].map((m) => m.id));
  const old = before.filter((m) => m.auto && !now.has(m.id)).map((m) => ({ ...m, retired: true }));
  const models = [...base, ...auto, ...old];
  check(models);
  assert(auto.length >= 5, 'too few models found: something changed at Hugging Face');
  fs.writeFileSync(new URL('models.json', HERE), JSON.stringify({ version: 1, models }, null, 1) + '\n');
  console.log(`${base.length} tested + ${auto.length} found + ${old.length} retired`);
  for (const m of auto) console.log(m.added, m.id, '|', m.name, '|', (m.fileBytes / 1e9).toFixed(2), 'GB', (m.tags ?? []).join('+'), JSON.stringify(m.apps));
}

if (process.argv.includes('--check')) {
  check(read('models.json').models);
  assert.equal(nameOf('Qwen3.5-4B-GGUF'), 'Qwen3.5 4B');
  assert.equal(nameOf('gemma-4-E2B-it-qat-q4_0-gguf'), 'Gemma 4 E2B');
  assert.equal(licenseOf({ license: 'cc-by-nc-4.0' }), null);
  const ago = (days) => new Date(Date.now() - days * 864e5).toISOString();
  const day = (id, createdAt, downloads = 9999) => ({ id, createdAt, downloads });
  assert.deepEqual(newest([day('Qwen/Qwen3-4B-GGUF', ago(90)), day('ggml-org/Qwen3.5-4B-GGUF', ago(30)), day('someone/Qwen9-4B-GGUF', ago(1)), day('Qwen/Qwen4-4B-GGUF', ago(1), 5), day('Qwen/Qwen2-7B-GGUF', ago(900))]).map((x) => x.r.id), ['ggml-org/Qwen3.5-4B-GGUF']);
  console.log('ok');
} else await main();
