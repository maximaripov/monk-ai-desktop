// Monk+ check for Monk Anywhere (owner 2026-12-20). The phone sends Apple's signed StoreKit 2 transaction (a JWS)
// in X-Monk-Plus. The relay checks it with Web Crypto only: Apple's signature chain up to the pinned Apple Root CA G3,
// then the bundle and product. Nothing is stored or logged: no account, no purchase database, no Apple ID.

export const BUNDLE = 'com.maximaripov.monkai';
export const PRODUCT = 'com.maximaripov.monkai.plus';
// SHA-256 of Apple Root CA - G3 (Apple trust store list, checked 2026-12-20).
export const APPLE_ROOT_G3 = '63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179';

const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

// Minimal DER reader: enough for X.509 certificates. Returns { tag, start (header), body, end }.
function tlv(d, i) {
  const tag = d[i];
  let len = d[i + 1];
  let p = i + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let k = 0; k < n; k++) len = len * 256 + d[p++];
  }
  return { tag, start: i, body: p, end: p + len };
}
function kids(d, node) {
  const out = [];
  for (let i = node.body; i < node.end; ) {
    const c = tlv(d, i);
    out.push(c);
    i = c.end;
  }
  return out;
}
const OID = { '2a8648ce3d040302': 'SHA-256', '2a8648ce3d040303': 'SHA-384', '2a8648ce3d030107': 'P-256', '2b81040022': 'P-384' };
const oidOf = (d, n) => OID[hex(d.slice(n.body, n.end))];
// Apple's markers, the same two its own server library checks: 1.2.840.113635.100.6.11.1 (signs App Store purchases)
// and 1.2.840.113635.100.6.2.1 (the authority above it). Developers hold other certificates under the same root, such
// as Apple Pay ones, and could sign a fake purchase with those.
const SIGNS_PURCHASES = '2a864886f76364060b01';
const APPLE_WWDR = '2a864886f76364060201';

// tbs bytes, the signature hash, the DER signature, the subject public key (SPKI bytes and curve), and extension OIDs.
function parseCert(der) {
  const cert = tlv(der, 0);
  const [tbs, alg, sig] = kids(der, cert);
  const f = kids(der, tbs);
  const o = f[0].tag === 0xa0 ? 1 : 0; // optional version
  const spki = f[o + 5];
  const curve = oidOf(der, kids(der, kids(der, spki)[0])[1]);
  const exts = f.find((n) => n.tag === 0xa3);
  return {
    tbs: der.slice(tbs.start, tbs.end),
    hash: oidOf(der, kids(der, alg)[0]),
    sig: der.slice(sig.body + 1, sig.end), // BIT STRING: skip the unused-bits byte
    spki: der.slice(spki.start, spki.end),
    curve,
    marks: exts ? kids(der, kids(der, exts)[0]).map((e) => kids(der, e)[0]).map((n) => hex(der.slice(n.body, n.end))) : [],
  };
}

// DER ECDSA (SEQUENCE of r, s) to the raw r||s Web Crypto expects.
function rawSig(der, size) {
  const seq = tlv(der, 0);
  const [r, s] = kids(der, seq);
  const fix = (n) => {
    let v = der.slice(n.body, n.end);
    while (v.length > size && v[0] === 0) v = v.slice(1);
    const out = new Uint8Array(size);
    out.set(v, size - v.length);
    return out;
  };
  const out = new Uint8Array(size * 2);
  out.set(fix(r));
  out.set(fix(s), size);
  return out;
}
const SIZE = { 'P-256': 32, 'P-384': 48 };
const keyOf = (c) => crypto.subtle.importKey('spki', c.spki, { name: 'ECDSA', namedCurve: c.curve }, false, ['verify']);

// Recently checked proofs, per Worker instance: a chat sends one request per message.
const seen = new Map();
const SEEN_MAX = 500;

// True when `jws` is Apple's signed transaction for Monk+ in this app, not revoked. `root` is for tests only.
export async function plusOk(jws, root = APPLE_ROOT_G3) {
  if (typeof jws !== 'string' || jws.length > 20_000) return false;
  const key = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(jws)));
  if (seen.has(key)) return seen.get(key);
  let ok = false;
  try {
    ok = await check(jws, root);
  } catch {
    ok = false;
  }
  if (seen.size >= SEEN_MAX) seen.delete(seen.keys().next().value);
  seen.set(key, ok);
  return ok;
}

async function check(jws, root) {
  const [h, p, s] = jws.split('.');
  if (!h || !p || !s) return false;
  const head = JSON.parse(new TextDecoder().decode(b64(h)));
  if (head.alg !== 'ES256' || !Array.isArray(head.x5c) || head.x5c.length !== 3) return false;
  const ders = head.x5c.map((c) => Uint8Array.from(atob(c), (ch) => ch.charCodeAt(0)));
  if (hex(await crypto.subtle.digest('SHA-256', ders[2])) !== root) return false;
  const [leaf, mid, top] = ders.map(parseCert);
  // Each certificate is signed by the next one up.
  for (const [child, parent] of [[leaf, mid], [mid, top]]) {
    if (!child.hash || !parent.curve) return false;
    const good = await crypto.subtle.verify({ name: 'ECDSA', hash: child.hash }, await keyOf(parent), rawSig(child.sig, SIZE[parent.curve]), child.tbs);
    if (!good) return false;
  }
  if (leaf.curve !== 'P-256') return false;
  if (!leaf.marks.includes(SIGNS_PURCHASES) || !mid.marks.includes(APPLE_WWDR)) return false;
  const signed = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, await keyOf(leaf), b64(s), new TextEncoder().encode(`${h}.${p}`));
  if (!signed) return false;
  const t = JSON.parse(new TextDecoder().decode(b64(p)));
  // shortcut: certificate dates are not checked, since a purchase stays valid after its signing certificate expires.
  // Check them against signedDate if Apple ever revokes a signing key.
  return t.bundleId === BUNDLE && t.productId === PRODUCT && !t.revocationDate;
}
