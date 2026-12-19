// Pure parts of the relay, shared by the Worker and its tests. The relay never sees the pairing key: both devices
// derive token = hex(SHA-512("monk-relay-v1" || key))[0..64] and room = hex(SHA-512(token))[0..64], so the Worker
// checks a join by hashing the token it is shown. No secret is stored on Cloudflare.

export const MAX_BODY = 16 * 1024 * 1024; // same cap as the desktop's own HTTP endpoint
export const MAX_REPLY = 64 * 1024 * 1024; // one request's reply, all lines together
export const PIECE = 256 * 1024; // WebSocket frames stay well under Cloudflare's message size limit
export const RATE_PER_MIN = 120;
export const MAX_PENDING = 16;
export const FIRST_FRAME_MS = 15_000; // the desktop must start answering within this

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

export async function roomOf(token) {
  return hex(await crypto.subtle.digest('SHA-512', new TextEncoder().encode(token))).slice(0, 64);
}

// True when the token belongs to this room. Both are 64 lower-case hex characters.
export async function roomOk(room, token) {
  if (!/^[0-9a-f]{64}$/.test(room) || !/^[0-9a-f]{64}$/.test(token)) return false;
  const want = await roomOf(token);
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= want.charCodeAt(i) ^ room.charCodeAt(i);
  return diff === 0;
}

// One text split into frames: {n, more} pieces, then {n, [last]: final piece}. The receiver joins them in order.
export function frames(n, last, text) {
  const out = [];
  let i = 0;
  for (; text.length - i > PIECE; i += PIECE) out.push(JSON.stringify({ n, more: text.slice(i, i + PIECE) }));
  out.push(JSON.stringify({ n, [last]: text.slice(i) }));
  return out;
}

// Requests in the last minute, oldest first; returns the kept list, or null when the room is over its rate.
export function admit(times, now) {
  const kept = times.filter((t) => now - t < 60_000);
  if (kept.length >= RATE_PER_MIN) return null;
  kept.push(now);
  return kept;
}
