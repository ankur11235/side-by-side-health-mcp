// Tests for the setup script. Everything here uses a pretend Cloudflare and a
// pretend connector on this computer; no real Worker or secret is ever touched.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SETTINGS, SetupStopped, checkClientId, checkClientSecret, checkConnector, checkEmail, cleanAddress, makeSealKey, makeWrangler, runSetup, scrub,
} from '../scripts/setup.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORIGIN = 'https://side-by-side-health-mcp.someone.workers.dev';
const CLIENT_ID = '123456789012-abcdefghijklmnopqrstuvwxyz012345.apps.googleusercontent.com';
// Built in two pieces so that code scanners do not mistake this made-up value for a real secret.
const CLIENT_SECRET = 'GOC' + 'SPX-made-up-for-tests-only';
const EMAIL = 'owner@example.com';

// ---- a pretend world -----------------------------------------------------------

/** A pretend Worker plus a pretend wrangler that stores what it is given. */
function pretendWorld({ answers, stored = {}, loggedIn = true, failOn = null } = {}) {
  const world = { stored: { ...stored }, said: [], asked: [], calls: [] };
  const queue = [...answers];
  const next = (question) => { world.asked.push(question); return Promise.resolve(queue.length ? queue.shift() : ''); };
  world.io = {
    say: (line) => world.said.push(line),
    ask: next,
    askHidden: (question) => { world.hiddenQuestions = (world.hiddenQuestions || 0) + 1; return next(question); },
    sleep: async () => {},
    wrangler: async (args, value) => {
      world.calls.push(args.join(' '));
      if (args[0] === 'whoami') return loggedIn ? { code: 0, output: 'You are logged in' } : { code: 0, output: 'You are not authenticated. Please run `wrangler login`.' };
      if (args[0] === 'secret' && args[1] === 'put') {
        if (args[2] === failOn) return { code: 1, output: 'pretend network error' };
        world.stored[args[2]] = value;
        return { code: 0, output: 'ok' };
      }
      throw new Error('unexpected wrangler call: ' + args.join(' '));
    },
    fetch: async (url) => {
      const { origin, pathname } = new URL(url);
      if (origin !== ORIGIN) throw new Error('getaddrinfo ENOTFOUND');
      const missing = Object.values(SETTINGS).map((s) => s.name).filter((name) => !world.stored[name]);
      if (missing.length) return new Response('Setup is not finished. Missing or too short: ' + missing.join(', '), { status: 500 });
      if (pathname === '/.well-known/oauth-authorization-server') return Response.json({ authorization_endpoint: origin + '/authorize' });
      return new Response('side-by-side-health-mcp is running. Add ' + origin + '/mcp to Claude as a custom connector.');
    },
  };
  world.text = () => world.said.join('\n');
  return world;
}

// ---- the whole flow -------------------------------------------------------------

test('setup: each value is saved under the right name, and the connector is confirmed running', async () => {
  const world = pretendWorld({ answers: [ORIGIN, CLIENT_ID, CLIENT_SECRET, EMAIL, 'yes'] });
  const result = await runSetup(world.io);
  assert.equal(result.ok, true);
  assert.equal(world.stored.GOOGLE_CLIENT_ID, CLIENT_ID);
  assert.equal(world.stored.GOOGLE_CLIENT_SECRET, CLIENT_SECRET);
  assert.equal(world.stored.ALLOWED_EMAIL, EMAIL);
  assert.ok(world.stored.SEAL_KEY.length >= 64, 'SEAL_KEY was created by the script');
  assert.deepEqual(Object.keys(world.stored).sort(), ['ALLOWED_EMAIL', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'SEAL_KEY'], 'no setting is ever named after a value');
  assert.deepEqual(world.calls, ['whoami', 'secret put GOOGLE_CLIENT_ID', 'secret put GOOGLE_CLIENT_SECRET', 'secret put ALLOWED_EMAIL', 'secret put SEAL_KEY']);
  assert.equal(world.hiddenQuestions, 1, 'only the client secret is asked for with hidden input');
  assert.match(world.text(), /✓ The connector is running/);
  assert.match(world.text(), new RegExp(ORIGIN.replaceAll('.', '\\.') + '/mcp'));
});

test('setup: the client secret and SEAL_KEY are never shown, and values never appear in a command', async () => {
  const world = pretendWorld({ answers: [ORIGIN, CLIENT_ID, CLIENT_SECRET, EMAIL, 'yes'] });
  await runSetup(world.io);
  const everythingShown = world.text() + world.asked.join('\n');
  assert.ok(!everythingShown.includes(CLIENT_SECRET));
  assert.ok(!everythingShown.includes(world.stored.SEAL_KEY));
  for (const call of world.calls) for (const value of [CLIENT_ID, CLIENT_SECRET, EMAIL, world.stored.SEAL_KEY]) assert.ok(!call.includes(value), 'values travel on the pipe, not in the command');
  assert.ok(!world.asked.some((q) => /GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET|ALLOWED_EMAIL/.test(q)), 'questions use plain names, not setting names');
});

test('setup: the mistakes made by hand are caught and asked again', async () => {
  const world = pretendWorld({
    answers: [
      ORIGIN,
      'GOOGLE_CLIENT_ID', // the setting's name instead of its value
      CLIENT_SECRET,      // the secret where the ID goes
      EMAIL,              // the email where the ID goes
      CLIENT_ID,
      CLIENT_ID,          // the ID again where the secret goes
      'GOOGLE_CLIENT_SECRET',
      CLIENT_SECRET,
      CLIENT_ID,          // the ID where the email goes
      EMAIL,
      'yes',
    ],
  });
  const result = await runSetup(world.io);
  assert.equal(result.ok, true);
  assert.equal(world.stored.GOOGLE_CLIENT_ID, CLIENT_ID);
  assert.equal(world.stored.GOOGLE_CLIENT_SECRET, CLIENT_SECRET);
  assert.equal(world.stored.ALLOWED_EMAIL, EMAIL);
  assert.equal(world.said.filter((line) => line.includes('✗')).length, 6);
  assert.ok(!world.text().includes(CLIENT_SECRET), 'a secret pasted in the wrong place is still not shown back');
});

test('setup: nothing is saved without a clear yes, when not signed in, or in a dry run', async () => {
  const declined = pretendWorld({ answers: [ORIGIN, CLIENT_ID, CLIENT_SECRET, EMAIL, ''] });
  assert.equal((await runSetup(declined.io)).ok, false);
  assert.deepEqual(declined.stored, {});

  const signedOut = pretendWorld({ answers: [ORIGIN, CLIENT_ID, CLIENT_SECRET, EMAIL, 'yes'], loggedIn: false });
  await assert.rejects(runSetup(signedOut.io), (error) => error instanceof SetupStopped && /wrangler login/.test(error.message));
  assert.deepEqual(signedOut.stored, {});

  const dry = pretendWorld({ answers: [ORIGIN, CLIENT_ID, CLIENT_SECRET, EMAIL, 'yes'] });
  await runSetup(dry.io, { dryRun: true });
  assert.deepEqual(dry.stored, {});
  assert.deepEqual(dry.calls, [], 'a dry run never starts Cloudflare\'s tool');
  assert.match(dry.text(), /would save Google client secret/);
});

test('setup: a failure names the step in plain words and what was already saved', async () => {
  const world = pretendWorld({ answers: [ORIGIN, CLIENT_ID, CLIENT_SECRET, EMAIL, 'yes'], failOn: 'ALLOWED_EMAIL' });
  await assert.rejects(runSetup(world.io), (error) => error instanceof SetupStopped && /your Google email address/.test(error.message) && /GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET/.test(error.message));
  assert.match(world.text(), /pretend network error/);
  assert.equal(world.stored.SEAL_KEY, undefined, 'it stopped at the failed step');
});

const SET_UP = { GOOGLE_CLIENT_ID: 'old-id', GOOGLE_CLIENT_SECRET: 'old-secret', ALLOWED_EMAIL: 'old@example.com', SEAL_KEY: 'old-seal-key' };

test('setup: a connector that already runs is left alone unless REPLACE is typed', async () => {
  const world = pretendWorld({ answers: [ORIGIN, ''], stored: SET_UP });
  const result = await runSetup(world.io);
  assert.equal(result.ok, true);
  assert.deepEqual(world.stored, SET_UP);
  assert.deepEqual(world.calls, []);
});

test('setup: replacing settings keeps the encryption key unless a new one is asked for', async () => {
  const kept = pretendWorld({ answers: [ORIGIN, 'REPLACE', '', CLIENT_ID, CLIENT_SECRET, EMAIL, 'yes'], stored: SET_UP });
  await runSetup(kept.io);
  assert.equal(kept.stored.SEAL_KEY, 'old-seal-key');
  assert.equal(kept.stored.GOOGLE_CLIENT_ID, CLIENT_ID);

  const fresh = pretendWorld({ answers: [ORIGIN, 'REPLACE', 'NEW', CLIENT_ID, CLIENT_SECRET, EMAIL, 'yes'], stored: SET_UP });
  await runSetup(fresh.io);
  assert.notEqual(fresh.stored.SEAL_KEY, 'old-seal-key');
});

test('setup: --check only looks, and says what is missing', async () => {
  const world = pretendWorld({ answers: [ORIGIN], stored: { GOOGLE_CLIENT_ID: 'x', SEAL_KEY: 'y' } });
  const result = await runSetup(world.io, { checkOnly: true });
  assert.equal(result.ok, false);
  assert.deepEqual(world.calls, []);
  assert.match(world.text(), /Still missing or too short: GOOGLE_CLIENT_SECRET, ALLOWED_EMAIL/);
});

test('setup: a wrong address is asked for again, and a wrong site is not mistaken for the connector', async () => {
  const world = pretendWorld({ answers: ['https://typo.someone.workers.dev', ORIGIN], stored: SET_UP });
  await runSetup(world.io, { checkOnly: true });
  assert.match(world.text(), /Nothing answered at https:\/\/typo\.someone\.workers\.dev/);
  assert.match(world.text(), /✓ The connector is running/);

  const stranger = async () => new Response('<html>Welcome</html>', { status: 200 });
  assert.equal((await checkConnector(stranger, ORIGIN)).state, 'other');
});

// ---- the checks on what is typed ----------------------------------------------------

test('address: redirect links from email apps are refused with an explanation', () => {
  const wrapped = [
    'https://nam12.safelinks.protection.outlook.com/?url=https%3A%2F%2Fside-by-side-health-mcp.someone.workers.dev%2Fmcp&data=05',
    'https://urldefense.com/v3/__https://side-by-side-health-mcp.someone.workers.dev/mcp__;!!abc',
    'https://www.google.com/url?q=https://side-by-side-health-mcp.someone.workers.dev/mcp&sa=D',
    'https://click.example-mailer.com/track?to=https%3A%2F%2Fside-by-side-health-mcp.someone.workers.dev',
  ];
  for (const link of wrapped) {
    const result = cleanAddress(link);
    assert.equal(result.ok, false, link);
    assert.match(result.problem, /redirect link/);
    assert.match(result.problem, /terminal/);
  }
});

test('address: the plain address is accepted in the forms people paste it', () => {
  for (const form of [ORIGIN, ORIGIN + '/', ORIGIN + '/mcp', ORIGIN + '/callback', '  <' + ORIGIN + '>  ', ORIGIN.replace('https://', '')]) {
    assert.deepEqual(cleanAddress(form), { ok: true, origin: ORIGIN }, form);
  }
  assert.equal(cleanAddress('http://side-by-side-health-mcp.someone.workers.dev').ok, false, 'plain http is refused');
  assert.equal(cleanAddress(ORIGIN + '/authorize?x=1').ok, false);
  assert.equal(cleanAddress('').ok, false);
  assert.equal(cleanAddress('http://localhost:8787').ok, true, 'a local test copy is allowed');
});

test('values: each question refuses the other two values and the setting names', () => {
  assert.equal(checkClientId(CLIENT_ID).ok, true);
  assert.equal(checkClientId('  ' + CLIENT_ID + '\n').value, CLIENT_ID);
  for (const wrong of ['', 'GOOGLE_CLIENT_ID', 'google_client_id', CLIENT_SECRET, EMAIL, 'abc']) assert.equal(checkClientId(wrong).ok, false, wrong);

  assert.equal(checkClientSecret(CLIENT_SECRET, CLIENT_ID).ok, true);
  assert.equal(checkClientSecret('a-secret-in-an-older-format-1234', CLIENT_ID).unusual, true, 'an unusual shape is allowed, with a note');
  for (const wrong of ['', 'GOOGLE_CLIENT_SECRET', 'SEAL_KEY', CLIENT_ID, EMAIL, ORIGIN, CLIENT_SECRET.replace('made-up', 'made up'), 'short']) assert.equal(checkClientSecret(wrong, CLIENT_ID).ok, false, wrong);

  assert.equal(checkEmail(' Owner@Example.com ').value, 'owner@example.com');
  for (const wrong of ['', 'ALLOWED_EMAIL', CLIENT_ID, CLIENT_SECRET, 'owner@', 'owner example.com']) assert.equal(checkEmail(wrong).ok, false, wrong);
});

test('SEAL_KEY: long, random, different every time', () => {
  const a = makeSealKey();
  const b = makeSealKey();
  assert.ok(a.length >= 64 && b.length >= 64);
  assert.notEqual(a, b);
  assert.equal(scrub('error near ' + a + ' end', [a]), 'error near [hidden] end');
});

// ---- the real plumbing, against stand-ins on this computer ------------------------------

test('wrangler runner: the script supplies the name, and the value arrives on the pipe exactly', async () => {
  const wrangler = makeWrangler([process.execPath, path.join(HERE, '..', 'test-support', 'fake-wrangler.mjs')], HERE);
  const result = await wrangler(['secret', 'put', 'GOOGLE_CLIENT_SECRET'], CLIENT_SECRET);
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.output), { args: ['secret', 'put', 'GOOGLE_CLIENT_SECRET'], input: CLIENT_SECRET });
  const failed = await wrangler(['secret', 'put', 'FAIL_ME'], 'x');
  assert.equal(failed.code, 1);
  assert.match(failed.output, /pretend failure/);
  const absent = await makeWrangler(['this-program-does-not-exist-anywhere'], HERE)(['whoami']);
  assert.equal(absent.code, 1);
});

test('the real script, run as a person would (dry run, against a pretend connector on this computer)', async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('Setup is not finished. Missing or too short: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, ALLOWED_EMAIL, SEAL_KEY');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = 'http://127.0.0.1:' + server.address().port;
  try {
    const child = spawn(process.execPath, [path.join(HERE, '..', 'scripts', 'setup.mjs'), '--dry-run'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.stdin.end(['GOOGLE_CLIENT_ID', address, 'GOOGLE_CLIENT_ID', CLIENT_ID, CLIENT_SECRET, EMAIL, 'yes'].join('\n') + '\n');
    const code = await new Promise((resolve) => child.on('close', resolve));
    assert.match(out, /dry run: nothing will be saved/);
    assert.match(out, /Found your connector/);
    assert.match(out, /That is the name of the setting/);
    assert.match(out, /would save Google client ID/);
    assert.match(out, /would save the encryption key/);
    assert.match(out, /not finished\. Still missing or too short: GOOGLE_CLIENT_ID/);
    assert.ok(!out.includes(CLIENT_SECRET), 'the secret is not echoed');
    assert.equal(code, 1, 'a connector that is not running ends with a failure code');
  } finally {
    server.close();
  }
});
