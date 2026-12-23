// End-to-end check of the relay under `wrangler dev` (default http://127.0.0.1:8787), with a stand-in computer.
//   node test/e2e.mjs [relay-url]
// Needs MONK_PLUS, a proof the relay under test accepts (plus.test.js writes one with WRITE_PROOF=<file>).
// The real computer app is checked by test/e2e-desktop.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import WebSocket from 'ws';

const BASE = process.argv[2] ?? 'http://127.0.0.1:8787';
const sha = (b) => createHash('sha512').update(b).digest('hex').slice(0, 64);
const token = sha(Buffer.concat([Buffer.from('monk-relay-v1'), Buffer.alloc(32, 3)]));
const room = sha(token);
const auth = { authorization: `Bearer ${token}`, 'x-monk-plus': process.env.MONK_PLUS ?? '' };
const reqUrl = `${BASE}/room/${room}/req`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function desktop(onFrame) {
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/room/${room}/desktop`, { headers: auth });
  const parts = new Map();
  ws.on('message', (raw) => {
    const f = JSON.parse(String(raw));
    if (typeof f.more === 'string') return parts.set(f.n, (parts.get(f.n) ?? '') + f.more);
    if (typeof f.body === 'string') {
      const body = (parts.get(f.n) ?? '') + f.body;
      parts.delete(f.n);
      return onFrame({ n: f.n, body }, ws);
    }
    onFrame(f, ws);
  });
  return new Promise((resolve, reject) => {
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}
const send = (ws, f) => ws.send(JSON.stringify(f));
const check = async (name, fn) => {
  await fn();
  console.log(`ok - ${name}`);
};

await check('wrong token is refused before the room', async () => {
  const r = await fetch(reqUrl, { method: 'POST', headers: { authorization: `Bearer ${'0'.repeat(64)}` }, body: 'x' });
  assert.equal(r.status, 401);
});

await check('no Monk+ proof, or a made-up one, gives 402', async () => {
  for (const proof of [undefined, 'a.b.c']) {
    const r = await fetch(reqUrl, { method: 'POST', headers: { authorization: auth.authorization, ...(proof && { 'x-monk-plus': proof }) }, body: 'x' });
    assert.equal(r.status, 402);
  }
});

await check('no computer connected gives 503', async () => {
  const r = await fetch(reqUrl, { method: 'POST', headers: auth, body: 'x' });
  assert.equal(r.status, 503);
});

const seen = [];
let mode = 'echo';
const ws = await desktop((f, sock) => {
  seen.push(f);
  if (f.cancel || mode === 'silent') return;
  if (mode === 'refuse') return send(sock, { n: f.n, status: 401 });
  send(sock, { n: f.n, ok: true });
  if (mode === 'slow') {
    send(sock, { n: f.n, line: 'first' });
    const t = setInterval(() => {
      try {
        send(sock, { n: f.n, line: 'tick' });
      } catch {
        clearInterval(t);
      }
    }, 300);
    setTimeout(() => clearInterval(t), 6000);
    return;
  }
  // echo: the body comes back as three lines, the long one in pieces.
  const big = 'b'.repeat(600_000);
  send(sock, { n: f.n, line: `len:${f.body.length}` });
  send(sock, { n: f.n, more: big.slice(0, 300_000) });
  send(sock, { n: f.n, line: big.slice(300_000) });
  setTimeout(() => send(sock, { n: f.n, line: 'last', end: true }), 400);
});
await sleep(300);

await check('a big body reaches the computer whole and the reply streams back', async () => {
  const body = 'q'.repeat(700_000);
  const t0 = Date.now();
  const r = await fetch(reqUrl, { method: 'POST', headers: auth, body });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('cache-control') ?? '', /no-transform/);
  const reader = r.body.getReader();
  let text = '';
  let firstAt = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (!firstAt) firstAt = Date.now() - t0;
    text += Buffer.from(value).toString();
  }
  const lines = text.split('\n');
  assert.equal(lines[0], `len:${body.length}`);
  assert.equal(lines[1].length, 600_000);
  assert.equal(lines[2], 'last');
  assert.ok(firstAt < Date.now() - t0 - 200, 'first bytes arrived before the end (streamed, not buffered)');
});

await check('a refused request passes the 401 through', async () => {
  mode = 'refuse';
  const r = await fetch(reqUrl, { method: 'POST', headers: auth, body: 'x' });
  assert.equal(r.status, 401);
});

await check('when the phone stops, the computer gets a cancel', async () => {
  mode = 'slow';
  const ctl = new AbortController();
  const r = await fetch(reqUrl, { method: 'POST', headers: auth, body: 'x', signal: ctl.signal });
  const reader = r.body.getReader();
  await reader.read();
  const n = seen.at(-1).n;
  ctl.abort();
  for (let i = 0; i < 40 && !seen.some((f) => f.n === n && f.cancel); i++) await sleep(100);
  assert.ok(seen.some((f) => f.n === n && f.cancel), 'cancel frame reached the computer');
});

await check('a new computer connection replaces the old one', async () => {
  mode = 'echo';
  const closed = new Promise((r) => ws.on('close', (code) => r(code)));
  const ws2 = await desktop((f, sock) => {
    send(sock, { n: f.n, ok: true });
    send(sock, { n: f.n, line: 'second', end: true });
  });
  assert.equal(await closed, 4000);
  const r = await fetch(reqUrl, { method: 'POST', headers: auth, body: 'x' });
  assert.equal(await r.text(), 'second\n');
  ws2.close();
});

console.log('relay e2e passed');
process.exit(0);
