// Monk AI relay (Phase 4+5, Track A): lets the phone reach the paired computer away from home.
//   GET  /room/<room>/desktop  WebSocket, held open by the computer app
//   POST /room/<room>/req      one sealed request from the phone; the reply lines stream back
//   GET  /signed-in, /client.json  sign-in to connectors (signin.js)
// The room calls send "Authorization: Bearer <token>". Bodies are the same NaCl secretboxes the home link uses; the relay
// passes them through untouched and never logs them. One Durable Object ("room") per pairing.
import { DurableObject } from 'cloudflare:workers';

import { plusOk } from './plus.js';
import { admit, FIRST_FRAME_MS, frames, MAX_BODY, MAX_PENDING, MAX_REPLY, roomOk } from './protocol.js';
import { signIn } from './signin.js';

const empty = (status) => new Response(null, { status });

export default {
  async fetch(req, env) {
    const page = signIn(req.method, req.url);
    if (page) return new Response(page.body, page);
    const m = new URL(req.url).pathname.match(/^\/room\/([0-9a-f]{64})\/(desktop|req)$/);
    if (!m) return empty(404);
    const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!(await roomOk(m[1], token))) return empty(401);
    // Phone requests are Monk Anywhere, a Monk+ feature: 402 without Apple's signed purchase. The computer needs none.
    if (m[2] === 'req' && !(await plusOk(req.headers.get('x-monk-plus')))) return empty(402);
    if (m[2] === 'desktop' ? req.headers.get('upgrade')?.toLowerCase() !== 'websocket' : req.method !== 'POST') return empty(400);
    if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY) return empty(413);
    return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(req);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // In memory only: an open phone request keeps the object awake, so nothing here is lost to hibernation.
    this.pending = new Map();
    this.next = 1;
    this.times = [];
    // The computer's keep-alive pings are answered without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch(req) {
    if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
      // One computer per room: a new connection replaces the old one.
      for (const old of this.ctx.getWebSockets()) {
        try {
          old.close(4000, 'replaced');
        } catch {}
      }
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ id: crypto.randomUUID() });
      return new Response(null, { status: 101, webSocket: client });
    }
    return this.forward(req);
  }

  // A replaced connection stays listed until its close finishes, which a computer that lost its network never does.
  desk() {
    return this.ctx.getWebSockets().find((ws) => ws.readyState === WebSocket.OPEN);
  }

  async forward(req) {
    const desk = this.desk();
    if (!desk) return empty(503);
    const times = admit(this.times, Date.now());
    if (!times || this.pending.size >= MAX_PENDING) return empty(429);
    this.times = times;
    const body = await req.text();
    if (body.length > MAX_BODY) return empty(413);
    const n = this.next++;
    const { readable, writable } = new TransformStream();
    let head;
    const p = { ws: desk, sock: desk.deserializeAttachment()?.id, writer: writable.getWriter(), started: false, size: 0, head: new Promise((r) => (head = r)) };
    p.resolve = head;
    p.timer = setTimeout(() => this.cancel(n, 504), FIRST_FRAME_MS);
    this.pending.set(n, p);
    req.signal?.addEventListener?.('abort', () => this.cancel(n));
    try {
      for (const f of frames(n, 'body', body)) desk.send(f);
    } catch {
      this.finish(n, 502);
    }
    const status = await p.head;
    if (status !== 200) return empty(status);
    return new Response(readable, {
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store, no-transform', 'content-encoding': 'identity' },
    });
  }

  // Frames from the computer: {n, ok} starts the reply, {n, more|line} carry it, {n, end} closes it,
  // {n, status} refuses the request before any line (401 when it does not open under the key).
  webSocketMessage(_ws, msg) {
    if (typeof msg !== 'string') return;
    let f;
    try {
      f = JSON.parse(msg);
    } catch {
      return;
    }
    const p = this.pending.get(f.n);
    if (!p) return;
    if (typeof f.status === 'number') return this.finish(f.n, f.status);
    if (!p.started) {
      p.started = true;
      clearTimeout(p.timer);
      p.resolve(200);
    }
    const text = typeof f.more === 'string' ? f.more : typeof f.line === 'string' ? `${f.line}\n` : '';
    if (text) {
      p.size += text.length;
      if (p.size > MAX_REPLY) return this.cancel(f.n);
      // The phone went away (Stop): tell the computer, which drops the request and stops the model.
      p.writer.write(new TextEncoder().encode(text)).catch(() => this.cancel(f.n));
    }
    if (f.end) this.finish(f.n);
  }

  finish(n, status = 502) {
    const p = this.pending.get(n);
    if (!p) return;
    this.pending.delete(n);
    clearTimeout(p.timer);
    if (!p.started) p.resolve(status);
    p.writer.close().catch(() => {});
  }

  cancel(n, status = 499) {
    const p = this.pending.get(n);
    if (!p) return;
    this.finish(n, status);
    try {
      p.ws.send(JSON.stringify({ n, cancel: true }));
    } catch {}
  }

  // Only the requests sent to that socket: a replaced connection must not end the new one's requests.
  webSocketClose(ws) {
    const id = ws.deserializeAttachment()?.id;
    for (const [n, p] of [...this.pending]) if (p.sock === id) this.finish(n, 502);
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }
}
