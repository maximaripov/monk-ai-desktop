var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/index.js
import { DurableObject } from "cloudflare:workers";

// src/protocol.js
var MAX_BODY = 16 * 1024 * 1024;
var MAX_REPLY = 64 * 1024 * 1024;
var PIECE = 256 * 1024;
var RATE_PER_MIN = 120;
var MAX_PENDING = 16;
var FIRST_FRAME_MS = 15e3;
var hex = /* @__PURE__ */ __name((buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join(""), "hex");
async function roomOf(token) {
  return hex(await crypto.subtle.digest("SHA-512", new TextEncoder().encode(token))).slice(0, 64);
}
__name(roomOf, "roomOf");
async function roomOk(room, token) {
  if (!/^[0-9a-f]{64}$/.test(room) || !/^[0-9a-f]{64}$/.test(token)) return false;
  const want = await roomOf(token);
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= want.charCodeAt(i) ^ room.charCodeAt(i);
  return diff === 0;
}
__name(roomOk, "roomOk");
function frames(n, last, text) {
  const out = [];
  let i = 0;
  for (; text.length - i > PIECE; i += PIECE) out.push(JSON.stringify({ n, more: text.slice(i, i + PIECE) }));
  out.push(JSON.stringify({ n, [last]: text.slice(i) }));
  return out;
}
__name(frames, "frames");
function admit(times, now) {
  const kept = times.filter((t) => now - t < 6e4);
  if (kept.length >= RATE_PER_MIN) return null;
  kept.push(now);
  return kept;
}
__name(admit, "admit");

// src/index.js
var empty = /* @__PURE__ */ __name((status) => new Response(null, { status }), "empty");
var src_default = {
  async fetch(req, env) {
    const m = new URL(req.url).pathname.match(/^\/room\/([0-9a-f]{64})\/(desktop|req)$/);
    if (!m) return empty(404);
    const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (!await roomOk(m[1], token)) return empty(401);
    if (m[2] === "desktop" ? req.headers.get("upgrade")?.toLowerCase() !== "websocket" : req.method !== "POST") return empty(400);
    if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return empty(413);
    return env.ROOMS.get(env.ROOMS.idFromName(m[1])).fetch(req);
  }
};
var Room = class extends DurableObject {
  static {
    __name(this, "Room");
  }
  constructor(ctx, env) {
    super(ctx, env);
    this.pending = /* @__PURE__ */ new Map();
    this.next = 1;
    this.times = [];
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }
  async fetch(req) {
    if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
      for (const old of this.ctx.getWebSockets()) {
        try {
          old.close(4e3, "replaced");
        } catch {
        }
      }
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ id: crypto.randomUUID() });
      return new Response(null, { status: 101, webSocket: client });
    }
    return this.forward(req);
  }
  desk() {
    return this.ctx.getWebSockets()[0];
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
    const p = { ws: desk, sock: desk.deserializeAttachment()?.id, writer: writable.getWriter(), started: false, size: 0, head: new Promise((r) => head = r) };
    p.resolve = head;
    p.timer = setTimeout(() => this.cancel(n, 504), FIRST_FRAME_MS);
    this.pending.set(n, p);
    req.signal?.addEventListener?.("abort", () => this.cancel(n));
    try {
      for (const f of frames(n, "body", body)) desk.send(f);
    } catch {
      this.finish(n, 502);
    }
    const status = await p.head;
    if (status !== 200) return empty(status);
    return new Response(readable, {
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store, no-transform", "content-encoding": "identity" }
    });
  }
  // Frames from the computer: {n, ok} starts the reply, {n, more|line} carry it, {n, end} closes it,
  // {n, status} refuses the request before any line (401 when it does not open under the key).
  webSocketMessage(_ws, msg) {
    if (typeof msg !== "string") return;
    let f;
    try {
      f = JSON.parse(msg);
    } catch {
      return;
    }
    const p = this.pending.get(f.n);
    if (!p) return;
    if (typeof f.status === "number") return this.finish(f.n, f.status);
    if (!p.started) {
      p.started = true;
      clearTimeout(p.timer);
      p.resolve(200);
    }
    const text = typeof f.more === "string" ? f.more : typeof f.line === "string" ? `${f.line}
` : "";
    if (text) {
      p.size += text.length;
      if (p.size > MAX_REPLY) return this.cancel(f.n);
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
    p.writer.close().catch(() => {
    });
  }
  cancel(n, status = 499) {
    const p = this.pending.get(n);
    if (!p) return;
    this.finish(n, status);
    try {
      p.ws.send(JSON.stringify({ n, cancel: true }));
    } catch {
    }
  }
  // Only the requests sent to that socket: a replaced connection must not end the new one's requests.
  webSocketClose(ws) {
    const id = ws.deserializeAttachment()?.id;
    for (const [n, p] of [...this.pending]) if (p.sock === id) this.finish(n, 502);
  }
  webSocketError(ws) {
    this.webSocketClose(ws);
  }
};

// node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default = drainBody;

// node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
__name(reduceError, "reduceError");
var jsonError = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    const body = JSON.stringify(error);
    const headers = {
      "Content-Type": "application/json",
      "MF-Experimental-Error-Stack": "true"
    };
    const encoded = encodeURIComponent(body);
    if (encoded.length <= 8192) {
      headers["MF-Experimental-Error-Stack-Payload"] = encoded;
    }
    return new Response(body, { status: 500, headers });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default = jsonError;

// .wrangler/tmp/bundle-gmqOKq/middleware-insertion-facade.js
var __INTERNAL_WRANGLER_MIDDLEWARE__ = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default
];
var middleware_insertion_facade_default = src_default;

// node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
__name(__facade_register__, "__facade_register__");
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__, "__facade_invokeChain__");
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
__name(__facade_invoke__, "__facade_invoke__");

// .wrangler/tmp/bundle-gmqOKq/middleware-loader.entry.ts
var __Facade_ScheduledController__ = class ___Facade_ScheduledController__ {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  scheduledTime;
  cron;
  static {
    __name(this, "__Facade_ScheduledController__");
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof ___Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler, "wrapExportedHandler");
function wrapWorkerEntrypoint(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = /* @__PURE__ */ __name((request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    }, "#fetchDispatcher");
    #dispatcher = /* @__PURE__ */ __name((type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    }, "#dispatcher");
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;
export {
  Room,
  __INTERNAL_WRANGLER_MIDDLEWARE__,
  middleware_loader_entry_default as default
};
//# sourceMappingURL=index.js.map
