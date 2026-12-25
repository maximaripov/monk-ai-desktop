// Two small public pages for Monk's connectors. Nothing is stored or logged.
//   GET /signed-in    some services only return to a web address, so this one hands the answer on to the app. The code in it
//                     is useless without the secret half that never leaves the phone (PKCE).
//   GET /client.json  who Monk is, for services that read an app's identity from its address (CIMD).
export const APP_RETURN = 'monkai://signed-in';
const KEEP = ['code', 'state', 'iss', 'error', 'error_description'];
const SAFE = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };

export function signIn(method, address) {
  const url = new URL(address);
  if (method !== 'GET') return null;
  if (url.pathname === '/signed-in') {
    const out = new URLSearchParams();
    for (const k of KEEP) {
      const v = url.searchParams.get(k);
      if (v && v.length <= 4096) out.set(k, v);
    }
    return { status: 302, headers: { ...SAFE, Location: `${APP_RETURN}?${out}` }, body: null };
  }
  if (url.pathname === '/client.json') {
    const base = `https://${url.host}`;
    const me = {
      client_id: `${base}/client.json`,
      client_name: 'Monk AI',
      client_uri: base,
      redirect_uris: [`${base}/signed-in`],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
    return { status: 200, headers: { ...SAFE, 'Cache-Control': 'public, max-age=3600', 'Content-Type': 'application/json' }, body: JSON.stringify(me) };
  }
  return null;
}
