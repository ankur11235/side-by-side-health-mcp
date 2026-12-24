// Tests for two faults found on real data, reproduced with made-up readings only:
//   1. sleep sessions that arrive without civil (local clock) times;
//   2. a week of steps that Google cuts off at 5,000 readings without saying so.
// No network is used; fetch is replaced by a pretend Google below.

import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, civilClock, daysBetween, sleepNights, windowFilter, workoutList } from '../src/compare.js';
import { SILENT_CEILING, TOOLS, makeContext } from '../src/tools.js';
import { APPLE, FITBIT } from './fixtures.js';

const F = 'Fitbit · Charge 6';
const A = 'Apple Health · Apple Watch';
const tool = (name) => TOOLS.find((t) => t.name === name);
const pad = (n) => String(n).padStart(2, '0');

// ---- 1. sleep times ----------------------------------------------------------

/** A sleep session as Google can send it: instants and offsets, but no civil times. */
const bareSleep = (source, interval) => ({
  dataSource: source,
  sleep: {
    interval,
    type: 'STAGES',
    summary: { minutesAsleep: '412', minutesAwake: '38', stagesSummary: [{ type: 'DEEP', minutes: '71', count: '4' }, { type: 'REM', minutes: '95', count: '5' }] },
    metadata: { nap: false, mainSleep: true },
  },
});

test('sleep: bed and wake times are filled in when Google sends no civil times', () => {
  // 17:40 UTC and 01:10 UTC with a +5:30 offset are 23:10 and 06:40 local.
  const point = bareSleep(FITBIT, { startTime: '2026-12-19T17:40:00Z', startUtcOffset: '19800s', endTime: '2026-12-20T01:10:00Z', endUtcOffset: '19800s' });
  const [night] = sleepNights([point], '2026-12-20', '2026-12-20', 'Asia/Kolkata');
  assert.equal(night.from, '2026-12-19 23:10');
  assert.equal(night.to, '2026-12-20 06:40');
  assert.equal(night.woke_on, '2026-12-20');
  assert.equal(night.minutes_asleep, 412);
  assert.equal(night.deep_minutes, 71);
});

test('sleep: with no offset either, the time is shown in the person\'s own time zone', () => {
  const point = bareSleep(APPLE, { startTime: '2026-12-19T17:40:00Z', endTime: '2026-12-20T01:10:00Z' });
  const [night] = sleepNights([point], '2026-12-20', '2026-12-20', 'Asia/Kolkata');
  assert.equal(night.from, '2026-12-19 23:10');
  assert.equal(night.to, '2026-12-20 06:40');
});

test('sleep: civil times are still preferred when present, in either shape', () => {
  const civil = { date: { year: 2026, month: 12, day: 20 }, time: { hours: 6, minutes: 5 } };
  assert.equal(civilClock(civil, '2026-12-20T00:00:00Z', '0s'), '2026-12-20 06:05');
  assert.equal(civilClock({ date: { year: 2026, month: 12, day: 20 } }), '2026-12-20 00:00', 'midnight comes with no time part');
  assert.equal(civilClock('2026-12-20T06:05:00'), '2026-12-20 06:05');
  assert.equal(civilClock(undefined, '2026-12-20T01:10:00Z', '-18000s'), '2026-12-19 20:10', 'offsets west of UTC work too');
  assert.equal(civilClock(undefined, undefined, undefined, 'Asia/Kolkata'), null, 'nothing to go on stays unknown');
});

test('workouts: start time is filled in the same way', () => {
  const point = { dataSource: FITBIT, exercise: { displayName: 'Run', activeDuration: '1800s', interval: { startTime: '2026-12-20T12:30:00Z', startUtcOffset: '19800s', endTime: '2026-12-20T13:00:00Z', endUtcOffset: '19800s' } } };
  assert.equal(workoutList([point], '2026-12-20', '2026-12-20', 'Asia/Kolkata')[0].started, '2026-12-20 18:00');
});

// ---- 2. steps over a long range ------------------------------------------------

/** One made-up step reading starting at a given local minute of a day (UTC used as local). */
function stepAt(source, date, minuteOfDay, count) {
  const hours = Math.floor(minuteOfDay / 60);
  const minutes = minuteOfDay % 60;
  const [year, month, day] = date.split('-').map(Number);
  const start = `${date}T${pad(hours)}:${pad(minutes)}:00Z`;
  return {
    dataSource: source,
    steps: { count: String(count), interval: { startTime: start, endTime: new Date(Date.parse(start) + 60_000).toISOString(), civilStartTime: { date: { year, month, day }, time: { hours, minutes } } } },
    civilKey: `${date}T${pad(hours)}:${pad(minutes)}:00`, // test-only helper for the pretend filter
  };
}

/**
 * A pretend Google that behaves like the real one did: newest readings first,
 * and never more than `ceiling` readings for one question, with NO next-page
 * token to say that more exist.
 */
function pretendGoogle(points, { ceiling = SILENT_CEILING, failDates = [] } = {}) {
  const asked = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    assert.equal(url.origin, 'https://health.googleapis.com');
    assert.equal(init.method ?? 'GET', 'GET', 'the health API is only ever read');
    const filter = url.searchParams.get('filter');
    asked.push(filter);
    const [, from] = filter.match(/>= "([^"]+)"/);
    const [, to] = filter.match(/< "([^"]+)"/);
    if (failDates.some((d) => from.startsWith(d))) return new Response(JSON.stringify({ error: { message: 'Backend error' } }), { status: 500 });
    const full = (bound) => (bound.length === 10 ? bound + 'T00:00:00' : bound);
    const matching = points
      .filter((p) => p.civilKey >= full(from) && p.civilKey < full(to))
      .sort((a, b) => b.civilKey.localeCompare(a.civilKey));
    return new Response(JSON.stringify({ dataPoints: matching.slice(0, ceiling) }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  return asked;
}

const WEEK_START = '2026-12-14';
const WEEK_END = '2026-12-20';
const ctx = { ...makeContext({ TIMEZONE: 'UTC' }, 'g-access', Date.parse('2026-12-24T12:00:00Z')) };

/** A busy week: 1,000 Fitbit readings of 10 steps and 600 Apple readings of 9 steps, every day. */
function busyWeek() {
  const points = [];
  for (const date of daysBetween(WEEK_START, WEEK_END)) {
    for (let i = 0; i < 1000; i++) points.push(stepAt(FITBIT, date, i, 10));
    for (let i = 0; i < 600; i++) points.push(stepAt(APPLE, date, i, 9));
  }
  return points; // 11,200 readings, more than twice the 5,000 ceiling
}

test('steps: the fault itself — one question for the whole week loses the oldest days silently', async () => {
  pretendGoogle(busyWeek());
  const res = await fetch('https://health.googleapis.com/v4/users/me/dataTypes/steps/dataPoints?filter=' + encodeURIComponent(`steps.interval.civil_start_time >= "${WEEK_START}" AND steps.interval.civil_start_time < "${addDays(WEEK_END, 1)}"`));
  const body = await res.json();
  assert.equal(body.dataPoints.length, 5000);
  assert.equal(body.nextPageToken, undefined, 'and Google gives no sign that more exist');
});

test('steps: a full week returns complete days, the same as asking for each day alone', async () => {
  const asked = pretendGoogle(busyWeek());
  const result = await tool('compare_daily').run({ metrics: ['steps'], start_date: WEEK_START, end_date: WEEK_END }, ctx);
  assert.equal(result.steps.days.length, 7);
  for (const row of result.steps.days) {
    assert.deepEqual(row.readings.map((r) => [r.source, r.value, r.readings]), [[A, 5400, 600], [F, 10000, 1000]], row.date + ' is complete');
    assert.equal(row.incomplete, undefined);
  }
  assert.deepEqual(result.steps.warnings, []);
  assert.equal(asked.length, 7, 'one question per day');

  const oldest = await tool('compare_daily').run({ metrics: ['steps'], start_date: WEEK_START, end_date: WEEK_START }, ctx);
  assert.deepEqual(oldest.steps.days[0].readings, result.steps.days[0].readings, 'the oldest day matches a one-day request');
});

test('steps: a day too busy for one question is read in slices and still comes out complete', async () => {
  const points = busyWeek();
  for (let i = 0; i < 1440; i++) for (let copy = 0; copy < 3; copy++) points.push(stepAt({ platform: 'HEALTH_CONNECT', device: { displayName: 'Phone ' + copy } }, '2026-12-16', i, 1));
  pretendGoogle(points); // 16 Dec now holds 5,920 readings
  const result = await tool('compare_daily').run({ metrics: ['steps'], start_date: WEEK_START, end_date: WEEK_END }, ctx);
  const day = result.steps.days.find((d) => d.date === '2026-12-16');
  assert.equal(day.readings.reduce((n, r) => n + r.readings, 0), 5920);
  assert.equal(day.incomplete, undefined);
  assert.deepEqual(result.steps.warnings, []);
});

test('steps: if a limit is still reached, the answer says so and names only the days affected', async () => {
  const points = busyWeek();
  for (let i = 0; i < 1440; i++) for (let copy = 0; copy < 16; copy++) points.push(stepAt({ platform: 'HEALTH_CONNECT', device: { displayName: 'Phone ' + copy } }, '2026-12-15', i, 1));
  pretendGoogle(points); // 15 Dec holds 24,640 readings: over 5,000 even in a six-hour slice
  const result = await tool('compare_daily').run({ metrics: ['steps'], start_date: WEEK_START, end_date: WEEK_END }, ctx);

  const flagged = result.steps.days.filter((d) => d.incomplete).map((d) => d.date);
  assert.deepEqual(flagged, ['2026-12-15']);
  const day = result.steps.days.find((d) => d.date === '2026-12-15');
  assert.match(day.note, /INCOMPLETE DAY/);
  assert.equal(day.difference, undefined, 'no gap is worked out from a partial total');
  assert.equal(result.steps.warnings.length, 1);
  assert.match(result.steps.warnings[0], /limit was reached/);
  assert.match(result.steps.warnings[0], /2026-12-15/);
  assert.doesNotMatch(result.steps.warnings[0], /2026-12-14|2026-12-16|2026-12-20/);
  const clean = result.steps.days.find((d) => d.date === '2026-12-14');
  assert.deepEqual(clean.readings.filter((r) => r.value !== null).map((r) => [r.source, r.value]), [[A, 5400], [F, 10000]], 'the other days are still complete');
});

test('steps: a day that Google fails to return is named, and the other days still answer', async () => {
  pretendGoogle(busyWeek(), { failDates: ['2026-12-17'] });
  const result = await tool('compare_daily').run({ metrics: ['steps'], start_date: WEEK_START, end_date: WEEK_END }, ctx);
  assert.deepEqual(result.steps.days.filter((d) => d.incomplete).map((d) => d.date), ['2026-12-17']);
  assert.match(result.steps.warnings.join(' '), /2026-12-17/);
  assert.deepEqual(result.steps.days[0].readings.map((r) => r.value), [5400, 10000]);
});

test('steps: when nothing at all can be read, the metric reports an error instead of empty days', async () => {
  pretendGoogle([], { failDates: ['2026-12'] });
  const result = await tool('compare_daily').run({ metrics: ['steps'], start_date: WEEK_START, end_date: WEEK_END }, ctx);
  assert.match(result.steps.error, /Backend error/);
});

test('slices of a day cover it exactly once', () => {
  assert.equal(windowFilter('steps', '2026-12-20', 0, 6), 'steps.interval.civil_start_time >= "2026-12-20T00:00:00" AND steps.interval.civil_start_time < "2026-12-20T06:00:00"');
  assert.equal(windowFilter('active-energy-burned', '2026-12-20', 18, 24), 'active_energy_burned.interval.civil_start_time >= "2026-12-20T18:00:00" AND active_energy_burned.interval.civil_start_time < "2026-12-21"');
});
