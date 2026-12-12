const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const { open } = window.__TAURI__.dialog;
const $ = (id) => document.getElementById(id);
const gb = (b) => `${(b / 1e9).toFixed(1)} GB`;
let busy = false;

function note(text) {
  $('note').textContent = text ?? '';
}

async function refresh() {
  const s = await invoke('status');
  $('model').textContent = s.loading ? 'Loading the model…' : s.model ? `Running: ${s.model}` : 'No model running.';
  $('stop').disabled = !s.running;
  $('addr').textContent = s.linkError ?? `This computer: ${s.ip}, port ${s.port}. If Windows asks, allow Monk AI on private networks.`;
  $('qr').innerHTML = s.qr;
  const list = $('models');
  list.replaceChildren(
    ...s.models.map((m) => {
      const row = document.createElement('div');
      row.className = 'model';
      const name = document.createElement('span');
      name.textContent = m.name + (s.model === m.name ? ' · running' : '');
      const btn = document.createElement('button');
      btn.className = 'plain';
      btn.textContent = m.downloaded ? 'Run' : 'Download';
      btn.disabled = busy || s.loading || s.model === m.name;
      btn.onclick = () => (m.downloaded ? run(m) : get(m));
      row.append(name, btn);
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
  if (path) start(path, path.split(/[\\/]/).pop().replace(/\.gguf$/i, ''));
};
$('stop').onclick = async () => {
  await invoke('stop_model');
  refresh();
};
$('show').onclick = () => {
  const hidden = $('qr').classList.toggle('hidden');
  $('show').textContent = hidden ? 'Show pairing code' : 'Hide pairing code';
};
$('repair').onclick = async () => {
  if (!confirm('Make a new code? Phones paired with the old code stop working until you pair them again.')) return;
  await invoke('new_pairing');
  refresh();
};

$('autostart').onchange = async (e) => {
  try {
    await invoke('set_autostart', { on: e.target.checked });
  } catch (err) {
    note(String(err));
  }
  e.target.checked = await invoke('autostart');
};

(async () => {
  $('autostart').checked = await invoke('autostart');
  const s = await invoke('status');
  const last = JSON.parse(localStorage.getItem(LAST) ?? 'null');
  if (last && !s.model && !s.loading) start(last.path, last.name);
  else refresh();
})();
setInterval(refresh, 3000);
