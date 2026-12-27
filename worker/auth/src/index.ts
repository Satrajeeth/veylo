/**
 * Optional stateless Cloudflare Worker for Veylo Web/PWA OAuth Device Flow CORS exchange.
 * - NO database, NO KV, NO task storage, NO token logging.
 * - Not needed for native apps (macOS, Android, iOS) or zero-backend Web PAT users.
 */
export interface Env {
  ALLOWED_ORIGINS?: string;
}

const ALLOWED_PATHS = new Map<string, string>([
  ['/login/device/code', 'https://github.com/login/device/code'],
  ['/login/oauth/access_token', 'https://github.com/login/oauth/access_token'],
]);

function corsHeaders(origin: string | null, env: Env): Record<string, string> {
  const allowList = (env.ALLOWED_ORIGINS ?? 'http://localhost:1420')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allowedOrigin = origin && allowList.includes(origin) ? origin : allowList[0] ?? '*';
  return {
    'Access-Control-Allow-Origin': allowedOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'Cache-Control': 'no-store',
  };
}

export async function handleRequest(
  request: Request,
  env: Env,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const origin = request.headers.get('Origin');
  const headers = corsHeaders(origin, env);

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers });
  }

  const url = new URL(request.url);
  if (url.pathname === '/health' && request.method === 'GET') {
    return new Response(JSON.stringify({ ok: true, stateless: true }), {
      status: 200,
      headers: { ...headers, 'Content-Type': 'application/json' },
    });
  }

  const upstream = ALLOWED_PATHS.get(url.pathname);
  if (!upstream || request.method !== 'POST') {
    return new Response(JSON.stringify({ error: 'Not found' }), {
      status: 404,
      headers: { ...headers, 'Content-Type': 'application/json' },
    });
  }

  const body = await request.text();
  const res = await fetchImpl(upstream, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body,
  });

  const text = await res.text();
  return new Response(text, {
    status: res.status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}

export default {
  fetch: (request: Request, env: Env) => handleRequest(request, env),
};
