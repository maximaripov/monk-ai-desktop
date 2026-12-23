import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { BUNDLE, PRODUCT, plusOk } from '../src/plus.js';

// A stand-in Apple chain made with openssl: root P-384, intermediate P-384, leaf P-256 (Apple's shapes).
const dir = mkdtempSync(join(tmpdir(), 'monkplus-'));
const ssl = (...a) => execFileSync('openssl', a, { cwd: dir, stdio: 'pipe' });
writeFileSync(join(dir, 'ca.ext'), 'basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n1.2.840.113635.100.6.2.1=DER:0500\n');
writeFileSync(join(dir, 'leaf.ext'), '1.2.840.113635.100.6.11.1=DER:0500\n');
ssl('ecparam', '-name', 'secp384r1', '-genkey', '-noout', '-out', 'root.key');
ssl('req', '-x509', '-new', '-key', 'root.key', '-sha384', '-days', '30', '-subj', '/CN=Test Root', '-out', 'root.pem');
ssl('ecparam', '-name', 'secp384r1', '-genkey', '-noout', '-out', 'mid.key');
ssl('req', '-new', '-key', 'mid.key', '-subj', '/CN=Test Mid', '-out', 'mid.csr');
ssl('x509', '-req', '-in', 'mid.csr', '-CA', 'root.pem', '-CAkey', 'root.key', '-CAcreateserial', '-sha384', '-days', '30', '-extfile', 'ca.ext', '-out', 'mid.pem');
ssl('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', 'leaf.key');
ssl('req', '-new', '-key', 'leaf.key', '-subj', '/CN=Test Leaf', '-out', 'leaf.csr');
ssl('x509', '-req', '-in', 'leaf.csr', '-CA', 'mid.pem', '-CAkey', 'mid.key', '-CAcreateserial', '-sha256', '-days', '30', '-extfile', 'leaf.ext', '-out', 'leaf.pem');
// Another certificate of the same authority without the purchase marker, like the ones Apple gives developers.
ssl('x509', '-req', '-in', 'leaf.csr', '-CA', 'mid.pem', '-CAkey', 'mid.key', '-CAcreateserial', '-sha256', '-days', '30', '-out', 'dev.pem');
// And an authority without Apple's marker.
writeFileSync(join(dir, 'plain.ext'), 'basicConstraints=critical,CA:TRUE\n');
ssl('x509', '-req', '-in', 'mid.csr', '-CA', 'root.pem', '-CAkey', 'root.key', '-CAcreateserial', '-sha384', '-days', '30', '-extfile', 'plain.ext', '-out', 'mid2.pem');

const der = (f) => Buffer.from(readFileSync(join(dir, f), 'utf8').replace(/-----[^-]+-----|\s/g, ''), 'base64');
const x5c = ['leaf.pem', 'mid.pem', 'root.pem'].map((f) => der(f).toString('base64'));
const ROOT = createHash('sha256').update(der('root.pem')).digest('hex');
const leafKey = createPrivateKey(readFileSync(join(dir, 'leaf.key')));
const u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

function jws(payload, chain = x5c, key = leafKey) {
  const h = u({ alg: 'ES256', x5c: chain });
  const p = u(payload);
  const s = sign('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `${h}.${p}.${s}`;
}
const GOOD = { bundleId: BUNDLE, productId: PRODUCT, environment: 'Sandbox' };

test('a signed Monk+ transaction from the pinned root passes', async () => {
  assert.equal(await plusOk(jws(GOOD), ROOT), true);
});

test('wrong root, product, bundle, revoked or tampered fails', async () => {
  assert.equal(await plusOk(jws({ ...GOOD, n: 1 })), false); // real Apple root pinned: the test root is refused
  assert.equal(await plusOk(jws({ ...GOOD, productId: 'other' }), ROOT), false);
  assert.equal(await plusOk(jws({ ...GOOD, bundleId: 'com.other' }), ROOT), false);
  assert.equal(await plusOk(jws({ ...GOOD, revocationDate: 1 }), ROOT), false);
  const [h, , s] = jws({ ...GOOD, n: 2 }).split('.');
  assert.equal(await plusOk(`${h}.${u({ ...GOOD, n: 3 })}.${s}`, ROOT), false);
  assert.equal(await plusOk(null, ROOT), false);
  assert.equal(await plusOk('a.b.c', ROOT), false);
});

test('a leaf not signed by the intermediate fails', async () => {
  const chain = [x5c[1], x5c[1], x5c[2]]; // the intermediate posing as the leaf: P-384, and self-signature chain breaks
  assert.equal(await plusOk(jws({ ...GOOD, n: 4 }, chain), ROOT), false);
});

test('a purchase signed with another certificate under the same root fails', async () => {
  const cert = (f) => der(f).toString('base64');
  assert.equal(await plusOk(jws({ ...GOOD, n: 5 }, [cert('dev.pem'), x5c[1], x5c[2]]), ROOT), false);
  assert.equal(await plusOk(jws({ ...GOOD, n: 6 }, [x5c[0], cert('mid2.pem'), x5c[2]]), ROOT), false);
});

// For test/e2e.mjs: a proof and the root it needs. Only a copy of the relay with that root swapped in accepts it.
if (process.env.WRITE_PROOF) writeFileSync(process.env.WRITE_PROOF, JSON.stringify({ proof: jws({ ...GOOD, n: 7 }), root: ROOT }));
