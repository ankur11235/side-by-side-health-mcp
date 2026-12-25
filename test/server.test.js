// End-to-end test: a pretend Claude signs in through a pretend Google and asks questions.
// No network is used; fetch is replaced by the fake below.

import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import worker from '../src/index.js';
import { clearAccessCache } from '../src/google.js';
import { APPLE, FITBIT, restingPoint, stepsPoint } from './fixtures.js';

const ORIGIN = 'https://health.example.test';
const env = {
  GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'test-secret-value',
  ALLOWED_EMAIL: 'Owner@Example.com',
  SEAL_KEY: 'unit-test-seal-key-unit-test-seal-key-0123456789',
  TIMEZONE: 'UTC',
};
const REDIRECT = 'https://claude.example.test/api/mcp/auth_callback';
const HEALTH_SCOPES = 'openid email https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly';

let google; // state of the fake Google, reset before each test

beforeEach(() => {
  clearAccessCache();
  google = { email: 'owner@example.com', revoked: [], calls: [], refreshOk: true, data: {} };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    google.calls.push(`${init.method || 'GET'} ${url.origin}${url.pathname}`);
    const body = new URLSearchParams(init.body || '');
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (url.href.startsWith('https://oauth2.googleapis.com/token')) {
      assert.equal(body.get('client_secret'), env.GOOGLE_CLIENT_SECRET);
      if (body.get('grant_type') === 'authorization_code') return json({ access_token: 'g-access', refresh_token: 'g-refresh-token', scope: HEALTH_SCOPES, expires_in: 3600 });
      return google.refreshOk ? json({ access_token: 'g-access', expires_in: 3600 }) : json({ error: 'invalid_grant' }, 400);
    }
    if (url.href.startsWith('https://oauth2.googleapis.com/revoke')) {
      google.revoked.push(body.get('token'));
      return json({});
    }
    if (url.href.startsWith('https://openidconnect.googleapis.com/v1/userinfo')) return json({ email: google.email, email_verified: true });
    if (url.origin === 'https://health.googleapis.com') {
      assert.equal(init.headers.authorization, 'Bearer g-access');
      assert.equal(init.method ?? 'GET', 'GET', 'the health API is only ever read');
      const dataType = url.pathname.split('/')[5];
      google.lastFilter = url.searchParams.get('filter');
      return json({ dataPoints: google.data[dataType] || [] });
    }
    throw new Error('unexpected outbound request to ' + url.origin);
  };
});

const call = (path, init) => worker.fetch(new Request(ORIGIN + path, init), env);
const s256 = (text) => createHash('sha256').update(text).digest('base64url');
const VERIFIER = 'verifier-verifier-verifier-verifier-verifier-123';

async function registerClient() {
  const res = await call('/register', { method: 'POST', body: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT] }) });
  assert.equal(res.status, 201);
  return (await res.json()).client_id;
}

/** Runs the browser part of sign-in and returns the Response of /callback. */
async function browserSignIn(clientId, { dropCookie = false } = {}) {
  const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, state: 'claude-state', code_challenge: s256(VERIFIER), code_challenge_method: 'S256' });
  const consent = await call('/authorize?' + query);
  assert.equal(consent.status, 200);
  const cookie = consent.headers.get('set-cookie').split(';')[0];
  const html = await consent.text();
  const googleUrl = new URL(html.match(/href="(https:\/\/accounts\.google\.com[^"]+)"/)[1].replaceAll('&amp;', '&'));
  assert.equal(googleUrl.searchParams.get('redirect_uri'), ORIGIN + '/callback');
  assert.ok(googleUrl.searchParams.get('scope').split(' ').every((s) => !s.includes('write')), 'only read scopes are requested');
  const back = new URLSearchParams({ code: 'google-code', state: googleUrl.searchParams.get('state') });
  return call('/callback?' + back, { headers: dropCookie ? {} : { cookie } });
}

async function fullSignIn() {
  const clientId = await registerClient();
  const cb = await browserSignIn(clientId);
  assert.equal(cb.status, 302);
  const back = new URL(cb.headers.get('location'));
  assert.equal(back.origin + back.pathname, REDIRECT);
  assert.equal(back.searchParams.get('state'), 'claude-state');
  const code = back.searchParams.get('code');
  const res = await call('/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: VERIFIER }) });
  assert.equal(res.status, 200);
  return { clientId, code, tokens: await res.json() };
}

const rpc = (token, method, params, id = 1) =>
  call('/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });

test('discovery documents point Claude at the sign-in endpoints', async () => {
  const meta = await (await call('/.well-known/oauth-authorization-server')).json();
  assert.equal(meta.authorization_endpoint, ORIGIN + '/authorize');
  assert.deepEqual(meta.code_challenge_methods_supported, ['S256']);
  const resource = await (await call('/.well-known/oauth-protected-resource/mcp')).json();
  assert.deepEqual(resource.authorization_servers, [ORIGIN]);
});

test('no token, or a made-up token, gets 401 and no data', async () => {
  for (const headers of [{}, { authorization: 'Bearer ' + 'x'.repeat(80) }]) {
    const res = await call('/mcp', { method: 'POST', headers, body: '{}' });
    assert.equal(res.status, 401);
    assert.match(res.headers.get('www-authenticate'), /resource_metadata=/);
  }
  assert.deepEqual(google.calls, [], 'Google was never contacted');
});

test('full sign-in, then tools work and only read', async () => {
  const { tokens } = await fullSignIn();
  assert.ok(!tokens.access_token.includes('g-refresh-token'), 'the Google permission is hidden inside the token');

  const init = await (await rpc(tokens.access_token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })).json();
  assert.equal(init.result.protocolVersion, '2025-06-18');
  assert.match(init.result.instructions, /never add or average/);

  const note = await call('/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + tokens.access_token }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  assert.equal(note.status, 202);

  const list = await (await rpc(tokens.access_token, 'tools/list')).json();
  assert.deepEqual(list.result.tools.map((t) => t.name), ['sources_status', 'compare_daily', 'compare_heart_rate', 'hrv', 'sleep', 'workouts', 'doctor_visit_page']);
  assert.ok(list.result.tools.every((t) => t.annotations.readOnlyHint === true));

  google.data.steps = [stepsPoint(FITBIT, '2026-12-20', 9, 1200), stepsPoint(APPLE, '2026-12-20', 9, 1100)];
  google.data['daily-resting-heart-rate'] = [restingPoint(FITBIT, '2026-12-20', 58)];
  const res = await (await rpc(tokens.access_token, 'tools/call', { name: 'compare_daily', arguments: { start_date: '2026-12-20', end_date: '2026-12-20' } })).json();
  const result = JSON.parse(res.result.content[0].text);
  assert.deepEqual(result.steps.days[0].readings.map((r) => r.value), [1100, 1200]);
  assert.deepEqual(result.resting_heart_rate.sources, ['Fitbit · Charge 6']);

  const status = await (await rpc(tokens.access_token, 'tools/call', { name: 'sources_status', arguments: {} })).json();
  assert.equal(JSON.parse(status.result.content[0].text).data.sleep, 'no readings from any source in this period');

  const bad = await (await rpc(tokens.access_token, 'tools/call', { name: 'compare_daily', arguments: { start_date: '2026-01-01', end_date: '2026-03-01' } })).json();
  assert.equal(bad.result.isError, true);
  const unknown = await (await rpc(tokens.access_token, 'tools/call', { name: 'delete_everything', arguments: {} })).json();
  assert.equal(unknown.error.code, -32602);

  assert.ok(google.calls.filter((c) => c.includes('health.googleapis.com')).every((c) => c.startsWith('GET ')));
});

test('a different Google account is refused and its permission revoked', async () => {
  google.email = 'someone.else@example.com';
  const cb = await browserSignIn(await registerClient());
  assert.equal(cb.status, 403);
  assert.equal(cb.headers.get('location'), null);
  assert.deepEqual(google.revoked, ['g-refresh-token']);
});

test('sign-in cannot be finished from a different browser', async () => {
  const cb = await browserSignIn(await registerClient(), { dropCookie: true });
  assert.equal(cb.status, 400);
  assert.ok(!google.calls.some((c) => c.includes('/token')), 'the Google code was never used');
});

test('a stolen code is useless without the PKCE secret or with another app', async () => {
  const { clientId, code } = await fullSignIn();
  const attempt = (fields) => call('/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: REDIRECT, code_verifier: VERIFIER, ...fields }) });
  assert.equal((await attempt({ code_verifier: 'wrong-wrong-wrong-wrong-wrong-wrong-wrong-wrong' })).status, 400);
  assert.equal((await attempt({ client_id: await registerClient() })).status, 400);
  assert.equal((await attempt({ redirect_uri: 'https://evil.example.test/cb' })).status, 400);
});

test('unregistered return addresses are rejected before anything else happens', async () => {
  const clientId = await registerClient();
  const query = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: 'https://evil.example.test/cb', code_challenge: s256(VERIFIER), code_challenge_method: 'S256' });
  assert.equal((await call('/authorize?' + query)).status, 400);
  const bad = await call('/register', { method: 'POST', body: JSON.stringify({ redirect_uris: ['http://evil.example.test/cb'] }) });
  assert.equal(bad.status, 400);
});

test('refresh works, and changing ALLOWED_EMAIL locks old tokens out', async () => {
  const { clientId, tokens } = await fullSignIn();
  const refresh = (e) => worker.fetch(new Request(ORIGIN + '/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId }) }), e);
  const fresh = await refresh(env);
  assert.equal(fresh.status, 200);
  assert.equal((await rpc((await fresh.json()).access_token, 'ping')).status, 200);

  const locked = { ...env, ALLOWED_EMAIL: 'new.owner@example.com' };
  assert.equal((await refresh(locked)).status, 400);
  const res = await worker.fetch(new Request(ORIGIN + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + tokens.access_token }, body: '{}' }), locked);
  assert.equal(res.status, 401);
});

test('when Google withdraws permission, Claude is told to sign in again', async () => {
  const { tokens } = await fullSignIn();
  clearAccessCache();
  google.refreshOk = false;
  assert.equal((await rpc(tokens.access_token, 'ping')).status, 401);
});

test('missing settings are reported by name only', async () => {
  const res = await worker.fetch(new Request(ORIGIN + '/'), { ...env, SEAL_KEY: undefined });
  assert.equal(res.status, 500);
  const body = await res.text();
  assert.match(body, /SEAL_KEY/);
  assert.ok(!body.includes(env.GOOGLE_CLIENT_SECRET));
});
