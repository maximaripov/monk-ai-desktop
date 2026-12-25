// Monk's two sign-in pages at a neutral address (owner, 2026-12-24: services should not show the Arkanum name).
import { signIn } from '../../relay/src/signin.js';

export default {
  async fetch(req, env) {
    const page = signIn(req.method, req.url);
    return page ? new Response(page.body, page) : env.ASSETS.fetch(req);
  },
};
