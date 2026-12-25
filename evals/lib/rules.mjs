// rules.mjs: plain checks, no AI. Two sorts:
//   1. the hand-worked checks written in each case;
//   2. standing rules that run on EVERY answer, whatever the case is about.

import { LABELS } from './readings.mjs';

const NAMES = ['source', 'date', 'woke_on', 'hour'];
const ABSENT = Symbol('not there');

/**
 * Follow a path into an answer. On a list, a step picks the entry by its source,
 * date, woke_on or hour; an object step such as {"source": "...", "nap": true}
 * picks the entry that matches all of it.
 */
function look(answer, path) {
  let here = answer;
  for (const step of path) {
    if (here === null || typeof here !== 'object') return ABSENT;
    if (Array.isArray(here) && typeof step !== 'number') {
      const wanted = typeof step === 'object' ? Object.entries(step) : null;
      here = here.find((item) => (wanted ? wanted.every(([k, v]) => item?.[k] === v) : NAMES.some((k) => item?.[k] === step)));
    } else here = Object.hasOwn(here, step) ? here[step] : undefined;
    if (here === undefined) return ABSENT;
  }
  return here;
}

/** Every number in an answer with the object that holds it, plus every piece of text. */
function walk(node, onNumber, onText, key = '', parent = null) {
  if (typeof node === 'number') onNumber(node, key, parent);
  else if (typeof node === 'string') onText(node, key);
  else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) walk(v, onNumber, onText, Array.isArray(node) ? key : k, Array.isArray(node) ? parent : node);
}

const show = (v) => (v === ABSENT ? 'nothing there' : JSON.stringify(v));

function runCheck(check, answer) {
  if (check.any) {
    const tried = check.any.map((c) => runCheck(c, answer));
    return tried.some((t) => t.ok) ? { ok: true } : { ok: false, got: tried.map((t) => t.got).join('; and ') };
  }
  if (check.nowhere) {
    let hit = null;
    walk(answer, (n) => { if (check.nowhere.includes(n)) hit = n; }, () => {});
    return hit === null ? { ok: true } : { ok: false, got: `the number ${hit} is in the answer` };
  }
  if (check.says || check.never_says) {
    let all = '';
    walk(answer, () => {}, (t) => { all += t + '\n'; });
    const found = new RegExp(check.says || check.never_says, 'i').test(all);
    return { ok: check.says ? found : !found, got: found ? 'the answer says it' : 'the answer does not say it' };
  }
  const value = look(answer, check.at);
  if ('is' in check) return { ok: value === check.is, got: show(value) };
  if ('is_not' in check) return { ok: value !== check.is_not, got: show(value) };
  if ('count' in check) return { ok: Array.isArray(value) && value.length === check.count, got: Array.isArray(value) ? `${value.length} entries` : show(value) };
  if ('matches' in check) return { ok: typeof value === 'string' && new RegExp(check.matches, 'i').test(value), got: show(value) };
  if (check.absent) return { ok: value === ABSENT, got: show(value) };
  throw new Error('A check in a case has nothing to test: ' + JSON.stringify(check));
}

// ---- standing rules -----------------------------------------------------------

const MEASURED = /^(value|raw_sum|kcal|minutes|distance_km|average_bpm|min_bpm|max_bpm|hours_old|\w+_ms|\w+_minutes|minutes_\w+)$/;
const COUNTS = /^(readings|percent_of_average)$/;

function standingRules(testCase, answer) {
  const out = [];
  const used = new Set((testCase.readings || []).map((r) => (typeof r.source === 'string' ? LABELS[r.source] : null)));
  const known = used.has(null) ? null : used; // a case with an unlisted device skips the name check

  const unlabelled = [];
  walk(answer, (n, key, parent) => {
    if (COUNTS.test(key) || / minus /.test(key)) return; // "A minus B" names both sources itself
    const source = parent?.source;
    if (!MEASURED.test(key)) unlabelled.push(`${key} = ${n} is a number the evals don't know`);
    else if (!source) unlabelled.push(`${key} = ${n} has no source`);
    else if (known && !known.has(source)) unlabelled.push(`${key} = ${n} is credited to "${source}", which sent nothing`);
  }, () => {});
  out.push({ rule: 'source named', what: 'Every number in the answer names the device it came from', ok: !unlabelled.length, got: unlabelled.slice(0, 3).join('; ') });

  if (testCase.ask.tool === 'hrv') {
    const wrong = [];
    for (const [list, rows] of Object.entries(answer)) {
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        if (/^rmssd/.test(list) && /^Apple/.test(row.source)) wrong.push(`Apple Watch is in ${list}`);
        if (/^sdnn/.test(list) && /^Fitbit/.test(row.source)) wrong.push(`Fitbit is in ${list}`);
      }
    }
    walk(answer, (n, key) => { if (/diff|ratio|gap|minus|combined|percent/i.test(key)) wrong.push(`${key} = ${n} compares the two`); }, () => {});
    out.push({ rule: 'HRV kept apart', what: 'Fitbit and Apple Watch HRV sit in separate lists with nothing worked out between them', ok: !wrong.length, got: [...new Set(wrong)].slice(0, 3).join('; ') });
  }
  return out;
}

/** All the checks for one case. Each result: { rule, what, ok, got }. */
export function judgeByRules(testCase, { answer, failed }) {
  if (failed) return testCase.checks.map((c) => ({ rule: c.rule || testCase.rule, what: c.what, ok: false, got: 'the connector gave an error: ' + failed }));
  const written = testCase.checks.map((c) => ({ rule: c.rule || testCase.rule, what: c.what, ...runCheck(c, answer) }));
  return testCase.ask.method ? written : [...written, ...standingRules(testCase, answer)];
}
