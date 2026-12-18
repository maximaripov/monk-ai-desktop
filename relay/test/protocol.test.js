import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { admit, frames, PIECE, RATE_PER_MIN, roomOf, roomOk } from '../src/protocol.js';

// Same values the desktop (relay.rs) and phone (relay.test.ts) tests expect for the key [1; 32].
const TOKEN = '2941508cdce8ab957987a7b5cd6705c69db7394e43ab5adf18d8b1edaa683041';
const ROOM = 'd3ef3f9a269547c3766d60e9b864f76894d82f82f33da90f5dd1b50739ba2775';

test('token and room fixture match the shared derivation', async () => {
  const key = Buffer.alloc(32, 1);
  const token = createHash('sha512').update(Buffer.concat([Buffer.from('monk-relay-v1'), key])).digest('hex').slice(0, 64);
  assert.equal(token, TOKEN);
  assert.equal(await roomOf(TOKEN), ROOM);
});

test('only the right token opens a room', async () => {
  assert.equal(await roomOk(ROOM, TOKEN), true);
  assert.equal(await roomOk(ROOM, TOKEN.replace(/^2/, '3')), false);
  assert.equal(await roomOk(ROOM, ''), false);
  assert.equal(await roomOk(ROOM.toUpperCase(), TOKEN), false);
  assert.equal(await roomOk('../x', TOKEN), false);
});

test('frames split long text and join back in order', () => {
  const text = 'a'.repeat(PIECE * 2 + 5);
  const f = frames(7, 'body', text).map((x) => JSON.parse(x));
  assert.equal(f.length, 3);
  assert.ok(f.every((x) => x.n === 7));
  assert.equal(f[0].more.length, PIECE);
  assert.equal(f.slice(0, 2).map((x) => x.more).join('') + f[2].body, text);
  assert.deepEqual(frames(1, 'line', 'hi').map((x) => JSON.parse(x)), [{ n: 1, line: 'hi' }]);
  assert.deepEqual(frames(1, 'line', '').map((x) => JSON.parse(x)), [{ n: 1, line: '' }]);
});

test('rate limit lets RATE_PER_MIN through a minute, then frees up', () => {
  let t = [];
  for (let i = 0; i < RATE_PER_MIN; i++) t = admit(t, 1000 + i);
  assert.equal(admit(t, 2000), null);
  assert.ok(admit(t, 1000 + 60_000));
});
