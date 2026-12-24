#!/usr/bin/env node
// setup.mjs — gives your connector its four settings and checks that it runs.
//
// Why this exists: Cloudflare's own command asks for a setting's NAME first and
// its VALUE second, and it is easy to paste a value where the name goes. Here
// you are only ever asked for values, by their plain names, and the script
// supplies the setting names itself.
//
//   npm run setup              the real thing
//   npm run setup -- --check   only check that the connector is running
//   npm run setup -- --dry-run walk through everything without saving anything
//
// What it never does: it never prints your client secret or SEAL_KEY, never
// writes them to a file, and never sends them anywhere but to Cloudflare
// through Cloudflare's own tool (wrangler).

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The names the Worker expects. People never type these. */
export const SETTINGS = {
  clientId: { name: 'GOOGLE_CLIENT_ID', plain: 'Google client ID' },
  clientSecret: { name: 'GOOGLE_CLIENT_SECRET', plain: 'Google client secret' },
  email: { name: 'ALLOWED_EMAIL', plain: 'your Google email address' },
  sealKey: { name: 'SEAL_KEY', plain: 'the encryption key (SEAL_KEY)' },
};
const SETTING_NAMES = Object.values(SETTINGS).map((s) => s.name);

// ---- checks on what was typed (pure functions, easy to test) -----------------

const tidy = (text) => String(text ?? '').trim().replace(/^["'<\s]+|["'>\s]+$/g, '');
const isSettingName = (text) => SETTING_NAMES.includes(text.toUpperCase());

// Mail and chat apps often replace a link with their own "safe link" that
// passes through their servers first. Such a link is not your connector's address.
const WRAPPER_HOSTS = /(^|\.)(safelinks\.protection\.outlook\.com|urldefense\.com|urldefense\.proofpoint\.com|linkprotect\.cudasvc\.com|mimecast\.com|mimecastprotect\.com|clicktime\.symantec\.com|google\.com|t\.co|lnks\.gd|awstrack\.me|sendgrid\.net|mailchi\.mp|list-manage\.com|bit\.ly)$/i;

/** Returns { ok, origin } or { ok: false, problem }. */
export function cleanAddress(input) {
  let text = tidy(input);
  if (!text) return { ok: false, problem: 'Nothing was entered.' };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'https://' + text;
  let url;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, problem: 'That is not a web address.' };
  }
  const wrapped = WRAPPER_HOSTS.test(url.hostname) || /https?(:|%3A)|workers\.dev/i.test(url.search + url.hash) || /https?(:|%3A)(\/|%2F)/i.test(url.pathname);
  if (wrapped) {
    return { ok: false, problem: 'That looks like a redirect link that an email or chat app wrapped around your address (it starts with ' + url.hostname + '). Copy the address from the terminal where "npx wrangler deploy" printed it instead.' };
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return { ok: false, problem: 'The address must start with https://' };
  if (!local && !url.hostname.includes('.')) return { ok: false, problem: 'That is not a full web address.' };
  if (url.username || url.password || url.search || url.hash) return { ok: false, problem: 'Enter only the plain address, with nothing after it such as "?..." or "#...".' };
  if (!['', '/', '/mcp', '/callback'].includes(url.pathname.replace(/\/+$/, '') || '/')) {
    return { ok: false, problem: 'Enter only the address that "npx wrangler deploy" printed, for example https://side-by-side-health-mcp.YOUR-NAME.workers.dev' };
  }
  return { ok: true, origin: url.origin };
}

export function checkClientId(input) {
  const value = tidy(input);
  if (!value) return { ok: false, problem: 'Nothing was entered.' };
  if (isSettingName(value)) return { ok: false, problem: 'That is the name of the setting. Paste the value Google shows under "Client ID".' };
  if (/^GOCSPX-/i.test(value)) return { ok: false, problem: 'That looks like the client SECRET. This question wants the client ID, which ends in .apps.googleusercontent.com' };
  if (value.includes('@')) return { ok: false, problem: 'That looks like an email address. The client ID ends in .apps.googleusercontent.com' };
  if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(value)) return { ok: false, problem: 'A Google client ID looks like 1234567890-abc123def456.apps.googleusercontent.com. Copy it with the copy button next to "Client ID".' };
  return { ok: true, value };
}

export function checkClientSecret(input, clientId = '') {
  const value = String(input ?? '').trim();
  if (!value) return { ok: false, problem: 'Nothing was entered.' };
  if (isSettingName(value)) return { ok: false, problem: 'That is the name of the setting. Paste the value Google shows under "Client secret".' };
  if (value === clientId || /\.apps\.googleusercontent\.com$/.test(value)) return { ok: false, problem: 'That is the client ID again. This question wants the client SECRET, a shorter value shown next to it.' };
  if (value.includes('@')) return { ok: false, problem: 'That looks like an email address, not the client secret.' };
  if (/^https?:\/\//i.test(value)) return { ok: false, problem: 'That is a web address, not the client secret.' };
  if (/\s/.test(value)) return { ok: false, problem: 'The client secret has no spaces or line breaks. Copy it again with the copy button.' };
  if (value.length < 16) return { ok: false, problem: 'That is too short to be a client secret (' + value.length + ' characters). Copy it again with the copy button.' };
  return { ok: true, value, unusual: !/^GOCSPX-/.test(value) };
}

export function checkEmail(input) {
  const value = tidy(input).toLowerCase();
  if (!value) return { ok: false, problem: 'Nothing was entered.' };
  if (isSettingName(value)) return { ok: false, problem: 'That is the name of the setting. Type your own Google email address.' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@.]+$/.test(value)) return { ok: false, problem: 'That is not an email address. Type the Google address you will sign in with, for example you@gmail.com' };
  if (/\.apps\.googleusercontent\.com$/.test(value)) return { ok: false, problem: 'That is the client ID, not your email address.' };
  return { ok: true, value };
}

/** A fresh random key. 48 random bytes, far beyond the 32 characters the Worker asks for. */
export const makeSealKey = () => randomBytes(48).toString('base64');

// ---- is the connector running? ------------------------------------------------

/**
 * Looks at the connector's front page (a plain GET; nothing is sent to it).
 * Returns { state } where state is one of:
 *   running      all four settings are in place
 *   unfinished   it is our connector, but settings are missing ({ missing: [names] })
 *   other        something answered, but it is not this connector
 *   unreachable  nothing answered
 */
export async function checkConnector(fetchFn, origin) {
  let res;
  let body = '';
  try {
    res = await fetchFn(origin + '/', { redirect: 'manual' });
    body = (await res.text()).slice(0, 2000);
  } catch {
    return { state: 'unreachable' };
  }
  if (res.status === 200 && body.includes('side-by-side-health-mcp is running')) {
    try {
      const meta = await (await fetchFn(origin + '/.well-known/oauth-authorization-server')).json();
      if (meta.authorization_endpoint !== origin + '/authorize') return { state: 'other', status: res.status };
    } catch {
      return { state: 'other', status: res.status };
    }
    return { state: 'running' };
  }
  if (res.status === 500 && body.startsWith('Setup is not finished.')) {
    return { state: 'unfinished', missing: SETTING_NAMES.filter((name) => body.includes(name)) };
  }
  return { state: 'other', status: res.status };
}

// ---- the conversation -----------------------------------------------------------

async function askUntilValid(io, question, check, { hidden = false, tries = 5 } = {}) {
  for (let attempt = 0; attempt < tries; attempt++) {
    const answer = hidden ? await io.askHidden(question) : await io.ask(question);
    const result = check(answer);
    if (result.ok) return result;
    io.say('  ✗ ' + result.problem);
  }
  throw new SetupStopped('Too many tries. Nothing was changed by this question. Run "npm run setup" again when ready.');
}

export class SetupStopped extends Error {}

/**
 * The whole setup, with everything it touches passed in so it can be tested
 * with a pretend Cloudflare. io = { ask, askHidden, say, wrangler, fetch, sleep }.
 * Returns { ok, origin, saved: [names] }.
 */
export async function runSetup(io, { dryRun = false, checkOnly = false } = {}) {
  const saved = [];
  io.say('');
  io.say('Side-by-Side Health: connector setup' + (dryRun ? '  (dry run: nothing will be saved)' : ''));
  io.say('You will be asked for values by their plain names. You never type a setting name.');
  io.say('');

  // 1. Which connector?
  io.say('Step 1 of 4: your connector\'s address');
  io.say('This is the https://... address that "npx wrangler deploy" printed. Copy it from the terminal,');
  io.say('not from an email or chat message: those can swap it for a redirect link.');
  let origin;
  let status;
  for (let attempt = 0; ; attempt++) {
    ({ origin } = await askUntilValid(io, 'Connector address: ', cleanAddress));
    status = await checkConnector(io.fetch, origin);
    if (status.state === 'running' || status.state === 'unfinished') break;
    io.say(status.state === 'unreachable'
      ? '  ✗ Nothing answered at ' + origin + '. Check the address, and that "npx wrangler deploy" finished without errors.'
      : '  ✗ Something answered at ' + origin + ', but it is not this connector. Check the address.');
    if (attempt >= 3) throw new SetupStopped('Could not find the connector. Nothing was changed.');
  }
  io.say('  ✓ Found your connector at ' + origin);

  if (checkOnly) return report(io, origin, status, saved);

  let keepSealKey = false;
  if (status.state === 'running') {
    io.say('');
    io.say('This connector is already set up and running.');
    const answer = tidy(await io.ask('To replace its settings type REPLACE, or press Enter to leave everything as it is: '));
    if (answer !== 'REPLACE') {
      io.say('Left as it is. Nothing was changed.');
      return report(io, origin, status, saved);
    }
    io.say('The encryption key (SEAL_KEY) can stay as it is. Making a new one signs Claude out of this');
    io.say('connector everywhere, and you would have to connect again.');
    keepSealKey = tidy(await io.ask('Make a new encryption key too? Type NEW, or press Enter to keep the current one: ')) !== 'NEW';
  }

  // 2. Is Cloudflare's tool signed in? (Its output names your account, so it is not shown.)
  if (!dryRun) {
    const who = await io.wrangler(['whoami']);
    if (who.code !== 0 || /not authenticated|not logged in/i.test(who.output)) {
      throw new SetupStopped('Cloudflare\'s tool is not signed in. Run "npx wrangler login", then run "npm run setup" again. Nothing was changed.');
    }
  }

  // 3. The three values only you can supply.
  io.say('');
  io.say('Step 2 of 4: values from Google Cloud (the page shown after you created the "Web application" client)');
  const clientId = (await askUntilValid(io, 'Google client ID (ends in .apps.googleusercontent.com): ', checkClientId)).value;
  io.say('  ✓ Client ID looks right.');
  const secret = await askUntilValid(io, 'Google client secret (hidden as you paste, then press Enter): ', (text) => checkClientSecret(text, clientId), { hidden: true });
  io.say('  ✓ Client secret received (' + secret.value.length + ' characters, not shown).');
  if (secret.unusual) io.say('    Note: Google client secrets usually start with GOCSPX-. If sign-in fails later, copy the secret again and rerun this.');
  io.say('');
  io.say('Step 3 of 4: who may use this connector');
  const email = (await askUntilValid(io, 'Your Google email address (the only account that will be let in): ', checkEmail)).value;
  io.say('  ✓ Only ' + email + ' will be let in.');

  io.say('');
  io.say('Ready to save to your Cloudflare Worker:');
  io.say('  Google client ID      ' + clientId);
  io.say('  Google client secret  (hidden, ' + secret.value.length + ' characters)');
  io.say('  Allowed email         ' + email);
  io.say('  Encryption key        ' + (keepSealKey ? 'kept as it is' : 'a new random key, created now and never shown to anyone'));
  const go = tidy(await io.ask('Save these? Type yes to continue: ')).toLowerCase();
  if (go !== 'yes' && go !== 'y') {
    io.say('Stopped. Nothing was saved.');
    return { ok: false, origin, saved };
  }

  // 4. Save. The script supplies each setting name; the value travels on a private pipe, never on screen.
  io.say('');
  io.say('Step 4 of 4: saving and checking');
  const todo = [
    [SETTINGS.clientId, clientId],
    [SETTINGS.clientSecret, secret.value],
    [SETTINGS.email, email],
    ...(keepSealKey ? [] : [[SETTINGS.sealKey, makeSealKey()]]),
  ];
  for (const [setting, value] of todo) {
    if (dryRun) {
      io.say('  (dry run) would save ' + setting.plain);
      continue;
    }
    const result = await io.wrangler(['secret', 'put', setting.name], value);
    if (result.code !== 0) {
      io.say('  ✗ Could not save ' + setting.plain + '. Cloudflare\'s tool said:');
      io.say(indent(lastLines(scrub(result.output, [secret.value, value]), 6)));
      throw new SetupStopped('Stopped at "' + setting.plain + '". Saved so far: ' + (saved.join(', ') || 'nothing') + '. It is safe to run "npm run setup" again.');
    }
    saved.push(setting.name);
    io.say('  ✓ Saved ' + setting.plain);
  }

  // 5. Does it run now? New settings can take a few seconds to arrive.
  for (let attempt = 0; attempt < 8; attempt++) {
    status = await checkConnector(io.fetch, origin);
    if (status.state === 'running' || dryRun) break;
    await io.sleep(3000);
  }
  return report(io, origin, status, saved);
}

function report(io, origin, status, saved) {
  io.say('');
  if (status.state === 'running') {
    io.say('✓ The connector is running.');
    io.say('');
    io.say('Two addresses to copy from HERE (not from an email):');
    io.say('  In Google Cloud, under "Authorized redirect URIs":  ' + origin + '/callback');
    io.say('  In Claude, as the custom connector address:         ' + origin + '/mcp');
    io.say('');
    io.say('What this check cannot see: whether Google accepts your client ID and secret. That is');
    io.say('only tested when you click Connect in Claude. If Google then shows "redirect_uri_mismatch",');
    io.say('the first address above is missing or different in Google Cloud. If it shows "invalid_client",');
    io.say('run "npm run setup" again and paste the client ID and secret afresh.');
    return { ok: true, origin, saved };
  }
  if (status.state === 'unfinished') {
    io.say('✗ The connector is not finished. Still missing or too short: ' + (status.missing.join(', ') || 'unknown'));
    io.say('  Run "npm run setup" again. If it repeats, check that "npx wrangler deploy" and this script');
    io.say('  are run in the same folder and signed in to the same Cloudflare account.');
  } else {
    io.say('✗ Could not confirm that the connector is running at ' + origin + ' (' + status.state + ').');
  }
  return { ok: false, origin, saved };
}

const lastLines = (text, n) => String(text).trim().split('\n').slice(-n).join('\n');
const indent = (text) => text.split('\n').map((line) => '      ' + line).join('\n');
/** Belt and braces: remove any secret value from text before it is shown. */
export function scrub(text, values) {
  let out = String(text);
  for (const value of values) if (value) out = out.split(value).join('[hidden]');
  return out;
}

// ---- talking to the real terminal and the real wrangler ------------------------

/**
 * Runs Cloudflare's tool. A value, if given, is sent through a private pipe
 * (never as part of the command, where other programs could see it).
 * `command` can be replaced in tests by a stand-in program.
 */
export function makeWrangler(command = [process.platform === 'win32' ? 'npx.cmd' : 'npx', 'wrangler'], cwd = ROOT) {
  return (args, value) =>
    new Promise((resolve) => {
      const child = spawn(command[0], [...command.slice(1), ...args], {
        cwd,
        env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: process.platform === 'win32',
      });
      let output = '';
      child.stdout.on('data', (chunk) => { output += chunk; });
      child.stderr.on('data', (chunk) => { output += chunk; });
      child.on('error', (error) => resolve({ code: 1, output: 'Could not start Cloudflare\'s tool: ' + error.message }));
      child.on('close', (code) => resolve({ code: code ?? 1, output }));
      child.stdin.on('error', () => {});
      child.stdin.end(value === undefined ? '' : value);
    });
}

function makeTerminal() {
  const { stdin, stdout } = process;
  const say = (line) => stdout.write(line + '\n');

  if (!stdin.isTTY) {
    // Answers are being piped in (used for testing): read them line by line.
    const lines = [];
    const waiting = [];
    let ended = false;
    const rl = readline.createInterface({ input: stdin });
    rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : lines.push(line)));
    rl.on('close', () => { ended = true; waiting.splice(0).forEach((resolve) => resolve('')); });
    const next = (question) => {
      stdout.write(question + '\n');
      if (lines.length) return Promise.resolve(lines.shift());
      if (ended) return Promise.resolve('');
      return new Promise((resolve) => waiting.push(resolve));
    };
    return { say, ask: next, askHidden: next, close: () => rl.close() };
  }

  const ask = (question) =>
    new Promise((resolve) => {
      const rl = readline.createInterface({ input: stdin, output: stdout });
      rl.question(question, (answer) => { rl.close(); resolve(answer); });
    });

  // Reads keys one at a time with the terminal's echo switched off, so the
  // secret never appears on screen or in the terminal's scroll-back.
  const askHidden = (question) =>
    new Promise((resolve) => {
      stdout.write(question);
      let typed = '';
      stdin.setRawMode(true);
      stdin.resume();
      stdin.setEncoding('utf8');
      const finish = () => {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        stdout.write('\n');
      };
      const onData = (chunk) => {
        if (chunk.startsWith('\u001b')) return; // arrow keys and the like
        for (const ch of chunk) {
          if (ch === '\r' || ch === '\n') { finish(); resolve(typed); return; }
          if (ch === '\u0003') { finish(); say('Stopped. Nothing was saved by this question.'); process.exit(130); }
          if (ch === '\u007f' || ch === '\b') typed = typed.slice(0, -1);
          else if (ch >= ' ') typed += ch;
        }
      };
      stdin.on('data', onData);
    });

  return { say, ask, askHidden, close: () => {} };
}

async function main() {
  const flags = new Set(process.argv.slice(2));
  const unknown = [...flags].filter((f) => !['--dry-run', '--check'].includes(f));
  if (unknown.length) {
    console.log('Unknown option: ' + unknown.join(' ') + '\nUse: npm run setup   |   npm run setup -- --check   |   npm run setup -- --dry-run');
    process.exit(2);
  }
  const terminal = makeTerminal();
  const io = { ...terminal, wrangler: makeWrangler(), fetch: (url, init) => fetch(url, init), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };
  try {
    const result = await runSetup(io, { dryRun: flags.has('--dry-run'), checkOnly: flags.has('--check') });
    terminal.close();
    process.exit(result.ok ? 0 : 1);
  } catch (error) {
    terminal.close();
    if (error instanceof SetupStopped) {
      console.log('\n✗ ' + error.message);
      process.exit(1);
    }
    console.log('\n✗ Setup stopped unexpectedly: ' + (error?.message || 'unknown error'));
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
