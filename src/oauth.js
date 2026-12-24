// oauth.js — the sign-in dance.
//
// There are two separate "logins" chained together:
//   1. Claude signs in to THIS server (so only your Claude can call it).
//   2. This server signs in to Google (so it can read your health data).
// Step 2 happens in the middle of step 1. At the end, Claude holds a sealed
// envelope (see seal.js) that contains the Google permission. This server
// stores nothing.

import { seal, unseal, sha256Base64Url, randomToken, safeEqual, SealError } from './seal.js';
import { GOOGLE_AUTH_URL, GOOGLE_SCOPES, exchangeCode, fetchEmail, revokeToken } from './google.js';

const ACCESS_TTL = 60 * 60; // 1 hour
const REFRESH_TTL = 60 * 24 * 60 * 60; // 60 days, renewed on every use
const CODE_TTL = 120; // 2 minutes
const SIGN_IN_TTL = 10 * 60; // 10 minutes to finish the Google screen
const COOKIE = '__Host-sbs_nonce';

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });

const escapeHtml = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function page(title, bodyHtml, status = 200, headers = {}) {
  const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1.25rem;line-height:1.5">
<h1 style="font-size:1.3rem">${escapeHtml(title)}</h1>${bodyHtml}</body></html>`;
  return new Response(html, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      // Do not let another site show this page inside a frame and trick a click.
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      ...headers,
    },
  });
}

export const allowedEmail = (env) => String(env.ALLOWED_EMAIL || '').trim().toLowerCase();

function isAllowedRedirect(uri) {
  try {
    const url = new URL(uri);
    if (url.hash) return false;
    if (url.protocol === 'https:') return true;
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

function readCookie(request, name) {
  for (const part of (request.headers.get('cookie') || '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return '';
}

// ---- Discovery: tells Claude where the sign-in doors are -------------------

export function protectedResourceMetadata(origin) {
  return json({ resource: origin + '/mcp', authorization_servers: [origin], bearer_methods_supported: ['header'] });
}

export function authorizationServerMetadata(origin) {
  return json({
    issuer: origin,
    authorization_endpoint: origin + '/authorize',
    token_endpoint: origin + '/token',
    registration_endpoint: origin + '/register',
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  });
}

// ---- Step A: Claude introduces itself --------------------------------------
// Normally a server would save each app in a database and hand back an id.
// Here the id IS the saved record, sealed. Nothing to store, nothing to fill up.

export async function register(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'invalid_client_metadata', error_description: 'Body must be JSON' }, 400);
  }
  const uris = body?.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > 5 || !uris.every((u) => typeof u === 'string' && u.length <= 300 && isAllowedRedirect(u))) {
    return json({ error: 'invalid_redirect_uri', error_description: 'Give 1-5 https (or localhost) redirect_uris' }, 400);
  }
  const name = typeof body.client_name === 'string' ? body.client_name.slice(0, 80) : 'MCP client';
  const clientId = await seal(env.SEAL_KEY, 'client', { r: uris, n: name }, 0);
  return json(
    {
      client_id: clientId,
      client_name: name,
      redirect_uris: uris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    },
    201,
  );
}

// ---- Step B: a person lands here and is sent on to Google ------------------

export async function authorize(request, env, origin) {
  const q = new URL(request.url).searchParams;
  let client;
  try {
    client = await unseal(env.SEAL_KEY, 'client', q.get('client_id'));
  } catch {
    return page('Unknown app', '<p>This sign-in link is not valid. Remove the connector in Claude and add it again.</p>', 400);
  }
  const redirectUri = q.get('redirect_uri') || '';
  if (!client.r.includes(redirectUri)) {
    return page('Sign-in link problem', '<p>The return address does not match the app that asked.</p>', 400);
  }
  if (q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(q.get('code_challenge') || '')) {
    return page('Sign-in link problem', '<p>The app did not send the required security fields (PKCE S256).</p>', 400);
  }
  const clientState = (q.get('state') || '').slice(0, 500);

  // The nonce ties this sign-in to THIS browser. A link prepared in someone
  // else's browser cannot be finished in yours, and the other way round.
  const nonce = randomToken();
  const state = await seal(
    env.SEAL_KEY,
    'signin',
    { c: await sha256Base64Url(q.get('client_id')), r: redirectUri, p: q.get('code_challenge'), s: clientState, n: await sha256Base64Url(nonce) },
    SIGN_IN_TTL,
  );
  const google = new URL(GOOGLE_AUTH_URL);
  google.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: origin + '/callback',
    response_type: 'code',
    scope: GOOGLE_SCOPES.join(' '),
    access_type: 'offline', // ask for a long-lived permission
    prompt: 'consent', // always show the screen so Google returns that permission
    state,
  }).toString();

  return page(
    'Connect your health data',
    `<p><strong>${escapeHtml(client.n)}</strong> wants to read your Fitbit and Apple Health data through Google Health.</p>
<ul><li>Read-only: it cannot add, change or delete anything.</li>
<li>Only the one Google account this server is locked to will be accepted.</li>
<li>After sign-in you return to <code>${escapeHtml(new URL(redirectUri).host)}</code>.</li></ul>
<p>If you did not just add this connector yourself, close this page.</p>
<p><a href="${escapeHtml(google.toString())}" style="display:inline-block;padding:.7rem 1.1rem;background:#1a56db;color:#fff;border-radius:.5rem;text-decoration:none">Continue with Google</a></p>`,
    200,
    { 'set-cookie': `${COOKIE}=${nonce}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${SIGN_IN_TTL}` },
  );
}

// ---- Step C: Google sends the person back here -----------------------------

export async function callback(request, env, origin) {
  const q = new URL(request.url).searchParams;
  const clearCookie = { 'set-cookie': `${COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0` };
  let signin;
  try {
    signin = await unseal(env.SEAL_KEY, 'signin', q.get('state'));
  } catch {
    return page('Sign-in expired', '<p>That took too long or the link was reused. Go back to Claude and connect again.</p>', 400, clearCookie);
  }
  const nonce = readCookie(request, COOKIE);
  if (!nonce || !safeEqual(await sha256Base64Url(nonce), signin.n)) {
    return page('Sign-in not started here', '<p>Start from Claude in this same browser and try again.</p>', 400, clearCookie);
  }
  if (q.get('error') || !q.get('code')) {
    return page('Sign-in cancelled', '<p>Google did not grant access. Nothing was connected.</p>', 400, clearCookie);
  }

  let tokens;
  try {
    tokens = await exchangeCode(env, q.get('code'), origin + '/callback');
  } catch {
    return page('Google sign-in failed', '<p>Google did not accept the sign-in. Check the client ID, secret and redirect address in Google Cloud.</p>', 502, clearCookie);
  }
  const { email, verified } = await fetchEmail(tokens.access_token);
  if (!verified || !safeEqual(email, allowedEmail(env))) {
    // Wrong person: throw the permission away at Google and stop.
    await revokeToken(tokens.refresh_token || tokens.access_token);
    return page('This account is not allowed', '<p>This connector is locked to one Google account, and it is not the one you signed in with. Nothing was connected.</p>', 403, clearCookie);
  }
  const granted = String(tokens.scope || '').split(' ');
  if (!tokens.refresh_token || !GOOGLE_SCOPES.some((s) => s.includes('googlehealth') && granted.includes(s))) {
    await revokeToken(tokens.refresh_token || tokens.access_token);
    return page('Permission missing', '<p>Google did not return a lasting permission for any health data. Connect again and leave the health boxes ticked.</p>', 400, clearCookie);
  }

  const code = await seal(env.SEAL_KEY, 'code', { g: tokens.refresh_token, e: email, c: signin.c, r: signin.r, p: signin.p }, CODE_TTL);
  const back = new URL(signin.r);
  back.searchParams.set('code', code);
  if (signin.s) back.searchParams.set('state', signin.s);
  return new Response(null, { status: 302, headers: { location: back.toString(), 'cache-control': 'no-store', ...clearCookie } });
}

// ---- Step D: Claude swaps the code for tokens ------------------------------

async function issueTokens(env, grant) {
  return json({
    access_token: await seal(env.SEAL_KEY, 'access', { g: grant.g, e: grant.e }, ACCESS_TTL),
    token_type: 'Bearer',
    expires_in: ACCESS_TTL,
    refresh_token: await seal(env.SEAL_KEY, 'refresh', { g: grant.g, e: grant.e, c: grant.c }, REFRESH_TTL),
  });
}

export async function token(request, env) {
  const form = new URLSearchParams(await request.text());
  const invalid = (description) => json({ error: 'invalid_grant', error_description: description }, 400);
  const clientHash = await sha256Base64Url(form.get('client_id') || '');
  try {
    if (form.get('grant_type') === 'authorization_code') {
      const grant = await unseal(env.SEAL_KEY, 'code', form.get('code'));
      // PKCE: Claude proves it is the same app that started the sign-in by
      // revealing the secret whose fingerprint it sent at the start.
      const proof = await sha256Base64Url(form.get('code_verifier') || '');
      if (!safeEqual(grant.c, clientHash) || grant.r !== form.get('redirect_uri') || !safeEqual(grant.p, proof)) {
        return invalid('Code does not match this app');
      }
      return issueTokens(env, grant);
    }
    if (form.get('grant_type') === 'refresh_token') {
      const grant = await unseal(env.SEAL_KEY, 'refresh', form.get('refresh_token'));
      if (!safeEqual(grant.c, clientHash) || !safeEqual(grant.e, allowedEmail(env))) return invalid('Refresh token not valid here');
      return issueTokens(env, grant);
    }
  } catch (error) {
    if (error instanceof SealError) return invalid('Expired or not issued by this server');
    throw error;
  }
  return json({ error: 'unsupported_grant_type' }, 400);
}

/** Check the token on a data request. Returns { g: googleRefreshToken, e: email } or null. */
export async function readAccessToken(request, env) {
  const header = request.headers.get('authorization') || '';
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  try {
    const grant = await unseal(env.SEAL_KEY, 'access', header.slice(7).trim());
    // Checked on every request, so changing ALLOWED_EMAIL locks old tokens out.
    return safeEqual(grant.e, allowedEmail(env)) ? grant : null;
  } catch {
    return null;
  }
}
