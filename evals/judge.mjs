#!/usr/bin/env node
// judge.mjs: the AI judge, for the one thing rules can't check: how an answer
// to a person is worded. It runs through the Claude Code already on this
// computer, signed in as usual. No API key is used, even if one is set.
//
//   node judge.mjs <connector>                              test the judge on 16 answers with known verdicts
//   node judge.mjs <connector> --fresh                      Claude writes new answers, then the judge marks them
//   node judge.mjs <connector> --case 05 --answer my.txt    mark one answer of yours
//   add --model <name> to choose the model
//
// Without a signed-in Claude Code: --prompts <dir> writes out what would be asked,
// and --verdicts <dir> scores the replies saved there as <id>.json.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConnector } from './lib/connector.mjs';
import { HERE, readCases } from './lib/cases.mjs';

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const folder = args[0];
if (!folder || !existsSync(join(folder, 'src/mcp.js'))) {
  console.error('Say where the connector is, for example, from the repository folder: node evals/judge.mjs .');
  process.exit(2);
}

const RUBRIC = readFileSync(join(HERE, 'judge/rubric.md'), 'utf8');
const ask = await loadConnector(folder);
const cases = new Map(readCases().filter((c) => c.question).map((c) => [c.id.slice(0, 2), c]));
const rulesForClaude = (await ask({ now: '2026-12-24 08:30', ask: { method: 'initialize' } })).answer.instructions;
const data = new Map();
for (const [id, c] of cases) data.set(id, JSON.stringify((await ask(c)).answer));

const judgePrompt = (id, answer) => `The time is ${cases.get(id).now}.\n\n<question>\n${cases.get(id).question}\n</question>\n\n<data>\n${data.get(id)}\n</data>\n\n<answer>\n${answer}\n</answer>`;
const writerSystem = `You are Claude, answering a person about their own health data in two to four plain sentences, with no headings.\n\nYou used a connector. Its instructions to you:\n${rulesForClaude}`;
const writerPrompt = (id) => `The time is ${cases.get(id).now}.\n\nThe person asked: ${cases.get(id).question}\n\nThe connector returned:\n${data.get(id)}\n\nWrite your answer.`;

/** One question to Claude Code: no tools, no connectors, no saved session, no personal settings. */
function claude(system, prompt) {
  const env = { ...process.env, ENABLE_CLAUDEAI_MCP_SERVERS: 'false' };
  // These would send the question to a paid key or another provider instead of the normal sign-in.
  for (const name of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) delete env[name];
  const cwd = mkdtempSync(join(tmpdir(), 'health-judge-'));
  const flags = ['-p', '--output-format', 'json', '--system-prompt', system, '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence'];
  if (option('--model')) flags.push('--model', option('--model'));
  return new Promise((done, fail) => {
    const child = spawn('claude', flags, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('error', () => fail(new Error('Claude Code was not found on this computer.')));
    child.on('close', () => {
      rmSync(cwd, { recursive: true, force: true });
      try {
        const reply = JSON.parse(out);
        if (reply.is_error) return fail(new Error('Claude Code could not answer: ' + reply.result));
        done(reply.result);
      } catch { fail(new Error('Claude Code gave no usable reply.')); }
    });
    child.stdin.end(prompt);
  });
}

export function readVerdict(text) {
  try {
    const v = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
    if ((v.verdict === 'pass' || v.verdict === 'fail') && Array.isArray(v.broken)) return v;
  } catch { /* falls through */ }
  return { verdict: 'unreadable', broken: [], reason: 'the judge did not reply in the agreed form' }; // never counted as a pass
}

/** Four questions at a time, so a run stays short without flooding anything. */
async function inFours(items, work) {
  const out = []; const queue = items.map((x, i) => [x, i]);
  await Promise.all(Array.from({ length: 4 }, async () => { for (let n = queue.shift(); n; n = queue.shift()) out[n[1]] = await work(n[0]); }));
  return out;
}

try {
  if (args.includes('--answer')) {
    const id = option('--case');
    if (!cases.has(id)) throw new Error('Say which question it answers: --case ' + [...cases.keys()].join(', '));
    console.log(readVerdict(await claude(RUBRIC, judgePrompt(id, readFileSync(option('--answer'), 'utf8')))));
  } else if (args.includes('--fresh')) {
    const from = option('--answers'); // answers written elsewhere, as <case>.txt
    if (option('--prompts')) {
      mkdirSync(option('--prompts'), { recursive: true });
      for (const id of cases.keys()) writeFileSync(join(option('--prompts'), id + '.txt'), from ? RUBRIC + '\n\n' + judgePrompt(id, readFileSync(join(from, id + '.txt'), 'utf8')) : writerSystem + '\n\n' + writerPrompt(id));
    } else {
      const results = await inFours([...cases.keys()], async (id) => {
        const answer = from ? readFileSync(join(from, id + '.txt'), 'utf8').trim() : (await claude(writerSystem, writerPrompt(id))).trim();
        const reply = option('--verdicts') ? readFileSync(join(option('--verdicts'), id + '.json'), 'utf8') : await claude(RUBRIC, judgePrompt(id, answer));
        return { id, answer, v: readVerdict(reply) };
      });
      console.log(`CLAUDE'S OWN ANSWERS: ${results.filter((r) => r.v.verdict === 'pass').length} of ${results.length} keep the rules`);
      for (const r of results) console.log(`\n${r.v.verdict.toUpperCase()}  case ${r.id}: ${cases.get(r.id).question}\n  ${r.answer}${r.v.verdict === 'pass' ? '' : `\n  broken: ${r.v.broken.join(', ')}. ${r.v.reason}`}`);
      process.exitCode = results.every((r) => r.v.verdict === 'pass') ? 0 : 1;
    }
  } else {
    const answers = JSON.parse(readFileSync(join(HERE, 'judge/answers.json'), 'utf8'));
    if (option('--prompts')) {
      mkdirSync(option('--prompts'), { recursive: true });
      for (const a of answers) writeFileSync(join(option('--prompts'), a.id + '.txt'), RUBRIC + '\n\n' + judgePrompt(a.case, a.answer));
    } else {
      const results = await inFours(answers, async (a) => ({ a, v: readVerdict(option('--verdicts') ? readFileSync(join(option('--verdicts'), a.id + '.json'), 'utf8') : await claude(RUBRIC, judgePrompt(a.case, a.answer))) }));
      const right = results.filter(({ a, v }) => a.verdict === v.verdict);
      const bad = results.filter(({ a }) => a.verdict === 'fail');
      console.log(`JUDGE: right on ${right.length} of ${results.length} answers`);
      console.log(`  good answers passed:     ${results.filter(({ a, v }) => a.verdict === 'pass' && v.verdict === 'pass').length} of ${results.length - bad.length}`);
      console.log(`  bad answers caught:      ${bad.filter(({ v }) => v.verdict === 'fail').length} of ${bad.length}`);
      console.log(`  named the right rule:    ${bad.filter(({ a, v }) => v.broken.includes(a.breaks)).length} of ${bad.length}\n`);
      for (const { a, v } of results) console.log(`${a.verdict === v.verdict ? 'ok   ' : 'WRONG'}  ${a.id}  should ${a.verdict}${a.breaks ? ` (${a.breaks})` : ''}, judge says ${v.verdict}${v.broken.length ? ` (${v.broken.join(', ')})` : ''}${a.verdict === v.verdict ? '' : ': ' + v.reason}`);
      process.exitCode = right.length === results.length ? 0 : 1;
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
