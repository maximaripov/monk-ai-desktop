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
  $('keyfile').classList.toggle('hidden', !s.keyFile);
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
    // Imported models: the app remembers where the file is; Remove only takes it off this list.
    ...s.imported.map((m) => {
      const row = document.createElement('div');
      row.className = 'model';
      const name = document.createElement('span');
      name.textContent = `${m.name} · imported${m.exists ? '' : ' · File not found'}${s.model === m.name ? ' · running' : ''}`;
      name.title = m.path;
      const btns = document.createElement('span');
      const go = document.createElement('button');
      go.className = 'plain';
      go.textContent = 'Run';
      go.disabled = busy || s.loading || !m.exists || s.model === m.name;
      go.onclick = () => start(m.path, m.name);
      const rm = document.createElement('button');
      rm.className = 'plain';
      rm.textContent = 'Remove';
      rm.onclick = async () => {
        await invoke('remove_import', { path: m.path });
        // A removed model no longer starts by itself at the next launch.
        if (JSON.parse(localStorage.getItem(LAST) ?? 'null')?.path === m.path) localStorage.removeItem(LAST);
        refresh();
      };
      btns.append(go, rm);
      row.append(name, btns);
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
$('show').onclick = () => {
  const hidden = $('qr').classList.toggle('hidden');
  $('show').textContent = hidden ? 'Show pairing code' : 'Hide pairing code';
};
$('repair').onclick = async () => {
  if (!confirm('Make a new code? Phones paired with the old code stop working until you pair them again.')) return;
  await invoke('new_pairing');
  refresh();
};

// Plan 7b chat window.
let chatId = null;
let chatBusy = false;

function bubble(role, text) {
  const d = document.createElement('div');
  d.className = `msg ${role}`;
  d.textContent = text;
  $('log').append(d);
  $('log').scrollTop = $('log').scrollHeight;
  return d;
}

async function loadChats() {
  const list = await invoke('chat_list');
  const sel = $('chats');
  sel.replaceChildren(new Option('New chat', ''), ...list.map((c) => new Option(c.title, c.id)));
  sel.value = chatId ?? '';
}

async function openChat(id) {
  chatId = id || null;
  $('log').replaceChildren();
  if (chatId) for (const m of await invoke('chat_open', { id: chatId })) bubble(m.role, m.content);
}

$('chats').onchange = (e) => openChat(e.target.value);
$('say').onsubmit = async (e) => {
  e.preventDefault();
  const text = $('text').value.trim();
  if (!text || chatBusy) return;
  chatBusy = true;
  $('send').disabled = true;
  $('chatnote').textContent = '';
  $('text').value = '';
  bubble('user', text);
  const reply = bubble('assistant', '…');
  let got = '';
  const off = await listen('chat-token', (ev) => {
    got += ev.payload.token;
    reply.textContent = got;
    $('log').scrollTop = $('log').scrollHeight;
  });
  try {
    chatId = await invoke('chat_send', { conversationId: chatId, text });
    await loadChats();
  } catch (err) {
    reply.remove();
    $('chatnote').textContent = String(err);
  }
  off();
  chatBusy = false;
  $('send').disabled = false;
};

$('wipe').onclick = async () => {
  if (!confirm('Delete the copy of your Monk AI data on this computer? A paired phone puts it back at its next sync; unpair first to stop that.')) return;
  await invoke('wipe_synced');
  await openChat('');
  await loadChats();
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
    note(String(err));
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
  } catch (err) {
    note(String(err));
  }
  e.target.checked = await invoke('commands_on');
};

$('autostart').onchange = async (e) => {
  try {
    await invoke('set_autostart', { on: e.target.checked });
  } catch (err) {
    note(String(err));
  }
  e.target.checked = await invoke('autostart');
};

// Away from home (relay): what the connection is doing, in words.
const AWAY_STATES = {
  off: 'Off. Your phone reaches this computer only on the same Wi-Fi.',
  'not-set-up': 'The relay is not set up in this version.',
  connecting: 'Connecting to the relay…',
  connected: 'Connected. Your phone can reach this computer from anywhere.',
};
async function showAway() {
  const a = await invoke('away_mode');
  $('away').checked = a.on;
  $('awake').checked = a.awake;
  $('awake').disabled = !a.on;
  $('away-state').textContent = AWAY_STATES[a.state] ?? "Can't reach the relay right now. Trying again soon.";
}
$('away').onchange = async (e) => {
  await invoke('set_away', { on: e.target.checked });
  showAway();
};
$('awake').onchange = async (e) => {
  await invoke('set_awake', { on: e.target.checked });
  showAway();
};

(async () => {
  showAway();
  loadChats();
  showVault();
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
// Chats from the phone arrive with its syncs.
setInterval(() => !chatBusy && loadChats(), 15000);
