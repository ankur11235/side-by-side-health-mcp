#!/usr/bin/env node
// break.mjs: tests the evals themselves. Copies the connector to a temporary
// folder, breaks the copy one way at a time, and shows which breaks get noticed,
// by these evals and by the connector's own tests. The original is never touched.
//
//   node break.mjs <folder with the connector>

import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { HERE } from './lib/cases.mjs';
import { BREAKS } from './breaks/breaks.mjs';

const folder = process.argv[2];
if (!folder || !existsSync(join(folder, 'src/mcp.js'))) {
  console.error('Say where the connector is, for example, from the repository folder: node evals/break.mjs .');
  process.exit(2);
}

const run = (args, options) => new Promise((done) => execFile(process.execPath, args, { encoding: 'utf8', maxBuffer: 1e8, ...options }, (error, stdout) => done({ ok: !error, stdout })));

const failures = async (dir) => {
  const { results } = JSON.parse((await run([join(HERE, 'run.mjs'), dir, '--json'])).stdout);
  return new Map(results.flatMap((r) => r.checks.filter((c) => !c.ok).map((c) => [r.id + '|' + c.what, r.id])));
};
const ownTestsPass = async (dir) => (await run(['--test'], { cwd: dir })).ok;

const temp = mkdtempSync(join(tmpdir(), 'health-evals-'));
const copyTo = (name) => {
  const dir = join(temp, name);
  cpSync(folder, dir, { recursive: true, filter: (p) => !/node_modules|\.git$|\.wrangler|\.dev\.vars$/.test(p) });
  return dir;
};

try {
  const untouched = copyTo('untouched');
  const [before, clean] = await Promise.all([failures(untouched), ownTestsPass(untouched)]); // what already fails does not count as noticing a break
  if (!clean) console.log("Note: the connector's own tests already fail before any break, so that column means nothing.\n");

  const outcomes = [];
  const waiting = BREAKS.map((b, i) => [b, i]);
  const worker = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const [b, i] = next;
      const dir = copyTo('break-' + i);
      const path = join(dir, b.file);
      const source = readFileSync(path, 'utf8');
      const find = [b.find].flat().find((text) => source.split(text).length === 2);
      if (!find) continue; // the connector's code has changed since this break was written
      writeFileSync(path, source.replace(find, () => b.put));
      const [now, own] = await Promise.all([failures(dir), ownTestsPass(dir)]);
      outcomes[i] = { cases: [...new Set([...now].filter(([key]) => !before.has(key)).map(([, id]) => id.slice(0, 2)))], own: !own };
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism()) }, worker));

  console.log('BREAK'.padEnd(62) + 'THESE EVALS'.padEnd(30) + 'ITS OWN TESTS');
  for (const [i, b] of BREAKS.entries()) {
    const o = outcomes[i];
    if (!o) { console.log(b.name.padEnd(62) + 'could not be applied: the code has changed, so update breaks/breaks.mjs'); continue; }
    const where = o.cases.slice(0, 3).join(' ') + (o.cases.length > 3 ? ` and ${o.cases.length - 3} more` : '');
    console.log(b.name.padEnd(62) + (o.cases.length ? 'caught, case ' + where : 'MISSED').padEnd(30) + (o.own ? 'caught' : 'MISSED'));
  }
  const done = outcomes.filter(Boolean);
  console.log(`\nOf ${done.length} breaks: these evals caught ${done.filter((o) => o.cases.length).length}, the connector's own tests caught ${done.filter((o) => o.own).length}, nobody caught ${done.filter((o) => !o.cases.length && !o.own).length}.`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
