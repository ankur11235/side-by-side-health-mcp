#!/usr/bin/env node
// run.mjs: the one command. Puts every made-up case to a copy of the connector
// and prints a score, what failed and why.
//
//   node run.mjs <folder with the connector>            the score
//   node run.mjs <folder> --case 07                     one case, with the connector's answer
//   node run.mjs <folder> --json                        the same, for another program

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readCases } from './lib/cases.mjs';
import { loadConnector } from './lib/connector.mjs';
import { judgeByRules } from './lib/rules.mjs';

const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);

const folder = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--case');
if (!folder || !existsSync(join(folder, 'src/mcp.js'))) {
  console.error('Say where the connector is, for example, from the repository folder: node evals/run.mjs .');
  process.exit(2);
}
const only = option('--case');
const cases = readCases().filter((c) => !only || c.id.startsWith(only));
if (!cases.length) { console.error('No case starts with ' + only); process.exit(2); }
const ask = await loadConnector(folder);
const results = [];
for (const c of cases) {
  const reply = await ask(c);
  results.push({ id: c.id, title: c.title, why: c.why, reply, checks: judgeByRules(c, reply) });
}

const checks = results.flatMap((r) => r.checks);
const passed = checks.filter((c) => c.ok).length;
const failing = results.filter((r) => r.checks.some((c) => !c.ok));

if (args.includes('--json')) {
  console.log(JSON.stringify({ passed, total: checks.length, results: results.map(({ reply, ...r }) => r) }, null, 1));
} else {
  if (only) for (const [i, r] of results.entries()) {
    console.log(`${r.title}\n\nHow the right answer was worked out by hand:`);
    for (const line of cases[i].working) console.log('  ' + line);
    console.log('\nWhat the connector answered:\n' + JSON.stringify(r.reply.answer ?? r.reply, null, 2).slice(0, 6000) + '\n');
  }
  console.log(`SCORE: ${Math.floor((100 * passed) / checks.length)}%   ${passed} of ${checks.length} checks passed, ${cases.length - failing.length} of ${cases.length} cases clean\n`);
  const rules = new Map();
  for (const c of checks) { const r = rules.get(c.rule) || [0, 0]; r[0] += c.ok ? 1 : 0; r[1] += 1; rules.set(c.rule, r); }
  for (const [rule, [ok, all]] of rules) console.log(`  ${ok === all ? 'ok  ' : 'FAIL'}  ${rule.padEnd(24)} ${ok}/${all}`);
  if (failing.length) console.log('\nWHAT FAILED AND WHY');
  for (const r of failing) {
    console.log(`\n${r.id}: ${r.title}`);
    for (const c of r.checks.filter((x) => !x.ok)) console.log(`  should be:  ${c.what}\n  got:        ${c.got}`);
    console.log(`  why it matters: ${r.why}`);
  }
  if (failing.length) console.log('\nTo see one in full: node run.mjs <folder> --case <first two digits>');
}
process.exitCode = failing.length ? 1 : 0;
