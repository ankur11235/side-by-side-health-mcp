// index.js — the front door. Looks at each request's address and passes it on.

import * as oauth from './oauth.js';
import { handleMcp } from './mcp.js';
import { googleAccessToken, ReconnectError } from './google.js';

const REQUIRED = ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'ALLOWED_EMAIL', 'SEAL_KEY'];

// Browser-based MCP test tools need these. Safe to leave open: nothing here
// relies on cookies, only on a token the caller must already hold.
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};

function withCors(response) {
  const copy = new Response(response.body, response);
  for (const [key, value] of Object.entries(CORS)) copy.headers.set(key, value);
  return copy;
}

const text = (body, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });

async function route(request, env) {
  const url = new URL(request.url);
  const origin = url.origin;
  const { pathname } = url;
  const method = request.method;

  const missing = REQUIRED.filter((name) => !env[name]);
  if (missing.length || String(env.SEAL_KEY).length < 32) {
    // Names only, never values.
    return text('Setup is not finished. Missing or too short: ' + (missing.join(', ') || 'SEAL_KEY (needs 32+ characters)'), 500);
  }

  if (pathname === '/') return text('side-by-side-health-mcp is running. Add ' + origin + '/mcp to Claude as a custom connector.');

  if (pathname === '/authorize' && method === 'GET') return oauth.authorize(request, env, origin);
  if (pathname === '/callback' && method === 'GET') return oauth.callback(request, env, origin);

  // Everything below is called by programs, not opened in a browser tab.
  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (pathname.startsWith('/.well-known/oauth-protected-resource')) return withCors(oauth.protectedResourceMetadata(origin));
  if (pathname === '/.well-known/oauth-authorization-server') return withCors(oauth.authorizationServerMetadata(origin));
  if (pathname === '/register' && method === 'POST') return withCors(await oauth.register(request, env));
  if (pathname === '/token' && method === 'POST') return withCors(await oauth.token(request, env));

  if (pathname === '/mcp') {
    if (method !== 'POST') return withCors(new Response(null, { status: 405, headers: { allow: 'POST' } }));
    const unauthorized = () =>
      withCors(new Response(JSON.stringify({ error: 'invalid_token' }), {
        status: 401,
        headers: {
          'content-type': 'application/json',
          'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`,
        },
      }));
    const grant = await oauth.readAccessToken(request, env);
    if (!grant) return unauthorized();
    let googleToken;
    try {
      googleToken = await googleAccessToken(env, grant.g);
    } catch (error) {
      if (error instanceof ReconnectError) return unauthorized(); // makes Claude ask you to connect again
      throw error;
    }
    return withCors(await handleMcp(request, env, googleToken));
  }

  return text('Not found', 404);
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env);
    } catch {
      // Deliberately no logging: an error message could contain health data or a token.
      return new Response(JSON.stringify({ error: 'server_error' }), { status: 500, headers: { 'content-type': 'application/json' } });
    }
  },
};
