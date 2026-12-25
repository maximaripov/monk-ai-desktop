import assert from 'node:assert/strict';
import { test } from 'node:test';

import { signIn } from '../src/signin.js';

const at = (path) => signIn('GET', `https://relay.test${path}`);

test('the answer goes on to the app and nowhere else', () => {
  const r = at('/signed-in?code=a%26b&state=s&iss=https%3A%2F%2Fx.com&next=https%3A%2F%2Fevil.com');
  assert.equal(r.status, 302);
  assert.equal(r.headers.Location, 'monkai://signed-in?code=a%26b&state=s&iss=https%3A%2F%2Fx.com');
  assert.equal(r.headers['Cache-Control'], 'no-store');
});
test('the identity names its own address and the return page', () => {
  const me = JSON.parse(at('/client.json').body);
  assert.equal(me.client_id, 'https://relay.test/client.json');
  assert.deepEqual(me.redirect_uris, ['https://relay.test/signed-in']);
  assert.equal(me.token_endpoint_auth_method, 'none');
});
test('everything else is left to the relay', () => {
  assert.equal(at('/room/x/req'), null);
  assert.equal(signIn('POST', 'https://relay.test/signed-in'), null);
});
