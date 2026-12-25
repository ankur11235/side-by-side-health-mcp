// The doctor-visit page, checked with made-up readings and a pretend Google.

import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, daysBetween } from '../src/compare.js';
import { STEPS_SOURCE, direction, restingByDay, sleepByNight, stepsByDay, threeParts, unusualDays, visitPage } from '../src/summary.js';
import { APPLE, FITBIT, restingPoint, sleepPoint } from './fixtures.js';
import { TOOLS, makeContext } from '../src/tools.js';
import { END, NOW, START, madeUpMonths, pretendGoogle, visit } from '../test-support/made-up-months.mjs';

const F = 'Fitbit · Charge 6';
const A = 'Apple Health · Apple Watch';
const row = (page, starts) => page.split('\n').find((l) => l.startsWith(`| **${starts}`));
const mainPoints = (page) => page.split('## Main points\n\n')[1].split('\n\n')[0].split('\n');
const stepsRow = (date, count) => {
  const [year, month, day] = date.split('-').map(Number);
  return { civilStartTime: { date: { year, month, day } }, steps: count === undefined ? {} : { countSum: String(count) } };
};
const steady = (value, start = START, end = END) => new Map(daysBetween(start, end).map((d, i) => [d, value + (i % 3) - 1]));
const none = { sources: new Map(), notes: [] };
const only = (name, sources) => ({ sleep: none, resting_heart_rate: none, steps: none, [name]: { sources, notes: [] } });

test('visit page: 90 days ending yesterday, in one call, with three questions to Google and their pages', async () => {
  const asked = pretendGoogle(madeUpMonths());
  const { period, page } = await visit();
  assert.deepEqual(period, { from: START, to: END });
  assert.equal(daysBetween(period.from, period.to).length, 90);
  assert.match(page, /25 Sep 2026 to 23 Dec 2026 \(90 days\)/);
  assert.equal(asked.filter((a) => a.type === 'steps').length, 1);
  assert.ok(asked.length <= 12, `${asked.length} requests`);
});

test('visit page: every row and every main point names its source, and sources are never blended', async () => {
  pretendGoogle(madeUpMonths());
  const { page } = await visit();
  assert.match(row(page, 'Resting heart rate**, Fitbit'), /\| 60 bpm \| 63 bpm \| 65 bpm \| Higher by 5 bpm/);
  for (const line of page.split('\n').filter((l) => l.startsWith('| **'))) {
    assert.equal([F, A, STEPS_SOURCE].filter((s) => line.includes(s)).length, 1, line);
  }
  for (const line of mainPoints(page)) {
    for (const claim of line.split(/; |\), /)) assert.match(claim, /\((Fitbit|Apple Health)/, claim);
  }
  assert.doesNotMatch(page, /combined total|overall|total steps/i);
});

test('visit page: at most three main points, on top: changed, stood out, no clear change', async () => {
  pretendGoogle(madeUpMonths());
  const { page } = await visit();
  const [changed, stoodOut, steady, ...more] = mainPoints(page);
  assert.deepEqual(more, []);
  assert.match(changed, /first 30 days to last 30:\*\* resting heart rate higher, 60 bpm to 65 bpm \(Fitbit · Charge 6\)/);
  assert.match(stoodOut, /sleep 3h 34m to 3h 58m on 10–13 Nov, usually 6h 48m \(Fitbit · Charge 6\); resting heart rate .* on 2–5 Dec/);
  assert.match(steady, /No clear change:\*\* sleep \(Fitbit · Charge 6\), steps \(Fitbit or Google watch\)/);
  assert.match(page, /Other days that stood out\n\n- Steps 1,304 to 1,310 on 2–4 Dec/);
  assert.ok(page.indexOf('Main points') < page.indexOf('Fill in by hand') && page.indexOf('Fill in by hand') < page.indexOf('Usual levels'));
});

test('visit page: a figure resting on few days shows its count and stays out of the main points', async () => {
  pretendGoogle(madeUpMonths());
  const { page } = await visit();
  assert.match(row(page, 'Resting heart rate**, Apple'), /64 bpm \(only 8 of 30 days\)/);
  assert.ok(mainPoints(page).every((l) => !l.includes(A)));
  assert.doesNotMatch(row(page, 'Sleep'), /only/, 'six missing nights do not weaken the figure');
});

test('visit page: the lines to fill in by hand are always blank, whatever is asked', async () => {
  pretendGoogle(madeUpMonths());
  const blanks = (page) => page.split('## Fill in by hand')[1].split('## ')[0];
  const { page, how_to_show_it } = await visit();
  const empty = blanks(page);
  assert.equal(empty.replace(/\*\*(Symptoms or reason for the visit|Medicines and doses|Questions to ask)\*\*|[.\s]/g, ''), '');
  assert.equal(empty.match(/\.{70}/g).length, 6);
  assert.equal(blanks((await visit({ symptoms: 'headache', medicines: 'x' })).page), empty);
  const tool = TOOLS.find((t) => t.name === 'doctor_visit_page');
  assert.deepEqual(Object.keys(tool.inputSchema.properties), ['start_date', 'end_date'], 'there is no way to send them in');
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.match(how_to_show_it, /blank, even if you know/);
});

test('visit page: a device worn to sleep only twice is left off the page, and the answer says so', async () => {
  pretendGoogle(madeUpMonths());
  const { page, left_off_the_page } = await visit();
  assert.equal(row(page, 'Sleep per night**, Apple'), undefined);
  assert.deepEqual(left_off_the_page, ['Sleep per night, Apple Health · Apple Watch: readings on only 2 of 90 days, too few to summarise.']);
});

test('visit page: it reports and stops there, with no cause, condition, judgement or advice', async () => {
  pretendGoogle(madeUpMonths());
  const { page, how_to_show_it } = await visit();
  assert.doesNotMatch(page, /\b(because of|caused?|due to|suggests?|indicates?|may mean|should|recommend|try to|healthy|unhealthy|normal|abnormal|concerning|risk|illness|stress|good|bad|poor|improved?|worse)\b/i);
  assert.match(page, /not medical equipment/);
  assert.match(how_to_show_it, /Do not add a cause/);
});

test('visit page: steps are asked for by POST, read-only, and only for Fitbit and Google watches', async () => {
  const asked = pretendGoogle(madeUpMonths());
  await visit();
  const [steps] = asked.filter((a) => a.type === 'steps');
  assert.equal(steps.path, '/v4/users/me/dataTypes/steps/dataPoints:dailyRollUp');
  assert.equal(steps.http, 'POST');
  assert.equal(steps.body.dataSourceFamily, 'users/me/dataSourceFamilies/google-wearables');
  assert.deepEqual(steps.body.range, { start: { date: { year: 2026, month: 9, day: 25 } }, end: { date: { year: 2026, month: 12, day: 24 } } });
  assert.ok(asked.filter((a) => a.type !== 'steps').every((a) => a.http === 'GET'));
});

test('visit page: today is never included, and earlier periods can be asked for', async () => {
  pretendGoogle(madeUpMonths());
  assert.equal((await visit({ end_date: '2026-12-24' })).period.to, '2026-12-23');
  assert.deepEqual((await visit({ end_date: '2026-06-30' })).period, { from: '2026-04-02', to: '2026-06-30' });
  assert.equal((await visit({ start_date: '2026-11-24' })).period.from, '2026-11-24');
  await assert.rejects(visit({ start_date: '2026-12-10' }), /at least 30 days/);
  await assert.rejects(visit({ start_date: '2026-06-01' }), /At most 90 days/);
  await assert.rejects(visit({ end_date: 'last week' }), /Dates must look like/);
});

test('visit page: a measure Google fails to give is named as unread; the rest still appears', async () => {
  pretendGoogle(madeUpMonths(), { fail: ['steps'] });
  const { page } = await visit();
  assert.match(page, /Not on this page\n\n- Steps per day could not be read/);
  assert.ok(row(page, 'Sleep per night'));
  pretendGoogle(madeUpMonths(), { fail: ['steps', 'sleep', 'daily-resting-heart-rate'] });
  await assert.rejects(visit(), /Backend error/);
});

test('visit page: an empty account gives a page of unknowns, not zeros', async () => {
  pretendGoogle({ sleep: [], 'daily-resting-heart-rate': [], steps: [] });
  const { page } = await visit();
  assert.match(page, /Not enough readings/);
  assert.match(page, /Sleep per night: no readings from any device/);
  assert.doesNotMatch(page, /\b0 (steps|bpm)\b|0h 00m/);
});

test('visit page: the worst case stays under Cloudflare\'s 50 requests, even with every one retried', async () => {
  let count = 0;
  const failedOnce = new Set();
  globalThis.fetch = async (input, init) => {
    count += 1;
    const question = String(input) + (init.body || '');
    if (!failedOnce.has(question)) {
      failedOnce.add(question);
      return new Response('{}', { status: 503 });
    }
    const steps = question.includes('dailyRollUp');
    return Response.json({ [steps ? 'rollupDataPoints' : 'dataPoints']: [], nextPageToken: 'more' + count });
  };
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => realTimeout(fn, 0);
  try {
    const { page } = await visit();
    assert.match(page, /more records than could be read/);
  } finally {
    globalThis.setTimeout = realTimeout;
  }
  assert.ok(count + 1 < 50, `${count} requests, plus one for the Google token`);
});

test('visit page: a value sent as 0, or not sent, is missing', () => {
  const day = '2026-12-01';
  assert.equal(restingByDay([restingPoint(FITBIT, day, 0)], START, END).sources.size, 0);
  assert.equal(sleepByNight([sleepPoint(FITBIT, day, 0)], START, END).sources.size, 0);
  assert.equal(stepsByDay([stepsRow(day, 0), stepsRow('2026-12-02')], START, END).sources.size, 0);
});

test('visit page: a night in two pieces is added up; the same hours recorded twice are not', () => {
  const at = (p, from, to) => { p.sleep.interval.startTime = from; p.sleep.interval.endTime = to; return p; };
  const day = '2026-12-01';
  const first = () => at(sleepPoint(FITBIT, day, 180), '2026-11-30T22:00:00Z', '2026-12-01T01:10:00Z');
  const second = at(sleepPoint(FITBIT, day, 200), '2026-12-01T02:30:00Z', '2026-12-01T06:00:00Z');
  assert.equal(sleepByNight([first(), second], START, END).sources.get(F).get(day), 380);
  const again = at(sleepPoint(FITBIT, day, 170), '2026-11-30T22:05:00Z', '2026-12-01T01:00:00Z');
  const twice = sleepByNight([again, first()], START, END);
  assert.equal(twice.sources.get(F).get(day), 180);
  assert.match(twice.notes[0], /two records of the same hours/);
});

test('visit page: naps and Fitbit data copied through Apple Health are left out, and it says so', () => {
  const nap = sleepPoint(FITBIT, '2026-12-01', 45);
  nap.sleep.metadata.nap = true;
  const echo = { platform: 'HEALTH_KIT', application: { packageName: 'com.fitbit.FitbitMobile' } };
  const { sources, notes } = sleepByNight([nap, sleepPoint(echo, '2026-12-01', 400)], START, END);
  assert.equal(sources.size, 0);
  assert.match(notes.join(' '), /copied into Apple Health/);
  assert.match(notes.join(' '), /1 nap was not counted/);
  assert.equal(restingByDay([restingPoint(echo, '2026-12-01', 60)], START, END).sources.size, 0);
});

test('visit page: no direction is claimed from noise, tiny moves or too few readings', () => {
  const change = (days) => row(visitPage(only('resting_heart_rate', new Map([[F, days]])), START, END).page, 'Resting').split(' | ').at(-1);
  assert.match(change(steady(60)), /No clear change/);
  const lastPart = threeParts(START, END)[2].start;
  const moved = (by) => new Map([...steady(60)].map(([d, v]) => [d, d >= lastPart ? v + by : v]));
  assert.match(change(moved(1)), /No clear change/);
  assert.match(change(moved(6)), /Higher by 6 bpm/);
  assert.match(change(moved(-6)), /Lower by 6 bpm/);
  assert.match(change(new Map([...moved(6)].filter(([d]) => d < addDays(lastPart, 5)))), /Too few readings/);
  assert.equal(direction('resting_heart_rate', [60, 61], [70, 71]), null);
});

test('visit page: a difference that ordinary variation can explain is not called a change', () => {
  // Nights swing between 5h and 8h20m; the last part's middle value is 40 minutes higher, but the swings are far larger.
  const lastPart = threeParts(START, END)[2].start;
  const early = [300, 500, 340, 460, 380, 420];
  const late = [340, 500, 300, 460, 440, 440];
  const days = new Map(daysBetween(START, END).map((d, i) => [d, (d >= lastPart ? late : early)[i % 6]]));
  const page = visitPage(only('sleep', new Map([[F, days]])), START, END).page;
  assert.match(row(page, 'Sleep'), /6h 40m .*7h 20m .*No clear change/);
});

test('visit page: a slow drift is a change, not a string of unusual days', () => {
  const drift = new Map(daysBetween(START, END).map((d, i) => [d, 55 + i * 0.15]));
  assert.deepEqual(unusualDays(drift, 'resting_heart_rate'), []);
});

test('visit page: a low-step day is noticed even though steps cannot go below zero', () => {
  const days = steady(8000);
  days.set('2026-11-05', 900);
  assert.deepEqual(unusualDays(days, 'steps').map((u) => [u.start, u.side]), [['2026-11-05', -1]]);
});

test('visit page: many unusual days are cut to the largest and the rest counted, so the page stays one page', () => {
  const days = steady(60);
  for (let i = 3; i < 90; i += 11) days.set(addDays(START, i), 80 + i);
  const page = visitPage(only('resting_heart_rate', new Map([[F, days]])), START, END).page;
  assert.equal(page.match(/usually/g).length, 6);
  assert.match(page, /And 2 smaller\./);
});

test('visit page: the three parts cover every day exactly once', () => {
  for (const length of [30, 31, 32, 89, 90]) {
    const parts = threeParts(START, addDays(START, length - 1));
    assert.equal(parts.reduce((n, p) => n + p.days, 0), length);
    assert.equal(parts[1].start, addDays(parts[0].end, 1));
    assert.equal(parts[2].start, addDays(parts[1].end, 1));
  }
});

test('visit page: a device name cannot break the table or slip in formatting', () => {
  const odd = 'Band | x\n# Heading <b> **bold**';
  const page = visitPage(only('resting_heart_rate', new Map([[odd, steady(60)]])), START, END).page;
  assert.equal(row(page, 'Resting').split('|').length, 7);
  assert.doesNotMatch(page, /<b>|\n# Heading/);
});

test('visit page: the sample in docs matches what the code makes', async () => {
  const { readFile } = await import('node:fs/promises');
  pretendGoogle(madeUpMonths());
  const { page } = await visit({}, NOW);
  assert.ok((await readFile(new URL('../docs/sample-doctor-visit.md', import.meta.url), 'utf8')).endsWith(page));
});

test('visit page: the connector\'s time zone reaches the sleep figures', async () => {
  // 20:00 UTC with no offset and no civil time is already the next morning in India.
  const night = { dataSource: FITBIT, sleep: { interval: { startTime: '2026-11-30T13:00:00Z', endTime: '2026-11-30T20:00:00Z' }, summary: { minutesAsleep: '400' } } };
  assert.deepEqual([...sleepByNight([night], START, END, 'Asia/Kolkata').sources.get(F).keys()], ['2026-12-01']);
  // The same through the tool: its last night, waking 01:30 on 24 Dec in India, belongs to 24 Dec and not to the 23rd.
  const nights = daysBetween(START, '2026-12-23').map((d) => ({ dataSource: FITBIT, sleep: { interval: { startTime: `${d}T13:00:00Z`, endTime: `${d}T20:00:00Z` }, summary: { minutesAsleep: d === '2026-12-23' ? '60' : '400' } } }));
  globalThis.fetch = async (input) => Response.json(String(input).includes('/sleep/') && String(input).includes('2026-11-24') ? { dataPoints: nights } : {});
  const tool = TOOLS.find((t) => t.name === 'doctor_visit_page');
  const { page } = await tool.run({}, makeContext({ TIMEZONE: 'Asia/Kolkata' }, 'g', NOW));
  assert.doesNotMatch(page, /1h 00m/);
});
