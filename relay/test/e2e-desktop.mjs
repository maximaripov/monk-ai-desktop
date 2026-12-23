// End-to-end check: phone stand-in -> relay under `wrangler dev` -> the real computer app (test copy).
//   node test/e2e-desktop.mjs <MONK_DATA_DIR of the test copy> [relay-url]
// The test copy must run with MONK_DATA_DIR, MONK_PORT (not 47100), MONK_RELAY_URL and away mode on
// (an "away-on" file in MONK_DATA_DIR). It writes pair-code.txt there; the key in it is a throwaway test key.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import nacl from 'tweetnacl';

const [dir, BASE = 'http://127.0.0.1:8787'] = process.argv.slice(2);
const code = readFileSync(join(dir, 'pair-code.txt'), 'utf8').trim().split('|');
const key = new Uint8Array(Buffer.from(code[3], 'base64url'));
const sha = (b) => createHash('sha512').update(b).digest('hex').slice(0, 64);
const token = sha(Buffer.concat([Buffer.from('monk-relay-v1'), key]));
const url = `${BASE}/room/${sha(token)}/req`;

const seal = (text) => {
  const nonce = randomBytes(24);
  return Buffer.concat([nonce, Buffer.from(nacl.secretbox(Buffer.from(text), nonce, key))]).toString('base64');
};
const open = (line) => {
  const raw = Buffer.from(line, 'base64');
  const plain = nacl.secretbox.open(raw.subarray(24), raw.subarray(0, 24), key);
  return plain && JSON.parse(Buffer.from(plain).toString());
};

async function call(op, body, req = { t: Date.now(), id: randomBytes(12).toString('hex'), op, body }) {
  const r = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'x-monk-plus': process.env.MONK_PLUS ?? '' }, body: seal(JSON.stringify(req)) });
  const text = await r.text();
  const lines = text.split('\n').filter(Boolean).map(open);
  for (const l of lines) assert.equal(l?.rid, req.id, 'every line opens under the key and names the request');
  return { status: r.status, lines, req };
}
const check = async (name, fn) => {
  await fn();
  console.log(`ok - ${name}`);
};

await check('info comes back through the relay, sealed', async () => {
  const { status, lines } = await call('info', {});
  assert.equal(status, 200);
  assert.equal(typeof lines[0].contextTokens, 'number');
});

await check('a replayed request is refused (401)', async () => {
  const first = await call('info', {});
  const again = await call('info', {}, first.req);
  assert.equal(again.status, 401);
});

await check('chat with no model running gives the usual error line', async () => {
  const { lines } = await call('chat', { messages: [{ role: 'user', content: 'hi' }] });
  assert.match(lines[0].error, /No model/);
});

await check('a sync push over 256 KB and the pull back come through whole', async () => {
  const records = Array.from({ length: 300 }, (_, i) => ({ table: 'notes', id: `relay-e2e-${i}`, updated_at: Date.now(), deleted: 0, data: { title: 'x'.repeat(1500) } }));
  const push = await call('sync.push', { records });
  assert.equal(push.status, 200);
  assert.ok(push.lines[0].last > 0, JSON.stringify(push.lines[0]));
  const pull = await call('sync.pull', { after: 0 });
  const got = pull.lines.flatMap((l) => l.records ?? []).filter((r) => r.id.startsWith('relay-e2e-'));
  assert.equal(got.length, 300);
  assert.equal(got[0].data.title.length, 1500);
});

await check('a command is refused while "Allow commands" is off, as at home', async () => {
  const { lines } = await call('task', { job: 'shell', text: 'echo hi' });
  assert.match(lines[0].error, /Commands are off/);
});

console.log('desktop e2e through the relay passed');
