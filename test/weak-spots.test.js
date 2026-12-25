// Tests for seven weak spots found by running evals (made-up situations with
// answers worked out by hand). Made-up readings only; fetch is replaced below.

import test from 'node:test';
import assert from 'node:assert/strict';
import { dayOf, describeSource, workoutList } from '../src/compare.js';
import { TOOLS, makeContext } from '../src/tools.js';
import { APPLE, FITBIT, restingPoint, sleepPoint, stepsPoint } from './fixtures.js';

const F = 'Fitbit · Charge 6';
const A = 'Apple Health · Apple Watch';
const DAY = '2026-12-20';
const COPY = { platform: 'HEALTH_KIT', application: { packageName: 'com.fitbit.FitbitMobile' } };
const ctx = makeContext({ TIMEZONE: 'Asia/Kolkata' }, 'g-access', Date.parse('2026-12-24T03:00:00Z'));
const run = (name, args) => TOOLS.find((t) => t.name === name).run(args, ctx);

/**
 * A pretend Google. data: dataType -> function(from, to) returning readings, newest
 * first. It hands back at most 5,000 and gives no sign that more exist.
 */
function pretendGoogle(data, { refuseSlices = false } = {}) {
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    const filter = url.searchParams.get('filter');
    const [, from] = filter.match(/>= "([^"]+)"/);
    const [, to] = filter.match(/< "([^"]+)"/);
    if (refuseSlices && (from + to).includes('T')) return Response.json({ error: { message: 'Bad filter' } }, { status: 400 });
    const points = data[url.pathname.split('/')[5]]?.(from, to) || [];
    return Response.json({ dataPoints: points.slice(0, 5000) });
  };
}

/** Heart rate every `step` seconds through DAY, answering only for the hours asked. */
const heartRateEvery = (step, source = FITBIT) => (from, to) => {
  const at = (bound) => Date.parse((bound.length === 10 ? bound + 'T00:00:00' : bound) + 'Z');
  const [year, month, day] = DAY.split('-').map(Number);
  const out = [];
  for (let t = at(DAY + 'T23:59:59'); t >= at(DAY); t -= step * 1000) {
    if (t < at(from) || t >= at(to)) continue;
    const d = new Date(t);
    out.push({ dataSource: source, heartRate: { beatsPerMinute: '60', sampleTime: { civilTime: { date: { year, month, day }, time: { hours: d.getUTCHours(), minutes: d.getUTCMinutes() } } } } });
  }
  return out;
};

test('heart rate: a full day comes back complete, not cut off at 5,000 readings', async () => {
  pretendGoogle({ 'heart-rate': heartRateEvery(10) }); // 8,640 readings
  const table = await run('compare_heart_rate', { date: DAY });
  assert.equal(table.hours.length, 24);
  assert.equal(table.hours.reduce((n, h) => n + h.readings[0].readings, 0), 8640, 'no reading is lost or counted twice');
  assert.doesNotMatch(table.warnings.join(' '), /INCOMPLETE/);
});

test('heart rate: a day too full even in slices says it may be incomplete', async () => {
  pretendGoogle({ 'heart-rate': heartRateEvery(4) }); // 5,400 in every six hours
  assert.match((await run('compare_heart_rate', { date: DAY })).warnings.join(' '), /INCOMPLETE DAY/);
});

test('heart rate: if Google refuses the smaller questions, the part we have is kept and called a part', async () => {
  pretendGoogle({ 'heart-rate': heartRateEvery(10) }, { refuseSlices: true });
  const table = await run('compare_heart_rate', { date: DAY });
  assert.equal(table.hours.length, 14);
  assert.match(table.warnings.join(' '), /INCOMPLETE DAY/);
  assert.doesNotMatch(table.warnings.join(' '), /sent nothing/, 'an unread device is not called absent');
});

test('days: a reading with no local time and no offset uses the person\'s own time zone', async () => {
  // 23:30 UTC on 19 Dec is 05:00 on 20 Dec in India.
  const interval = { startTime: '2026-12-19T17:00:00Z', endTime: '2026-12-19T23:30:00Z' };
  assert.equal(dayOf('sleep', { interval }, 'Asia/Kolkata'), DAY);
  assert.equal(dayOf('sleep', { interval: { ...interval, endUtcOffset: '0s' } }, 'Asia/Kolkata'), '2026-12-19', 'an offset, even 0, still wins');
  pretendGoogle({ sleep: () => [{ dataSource: APPLE, sleep: { interval, summary: { minutesAsleep: '360' } } }] });
  const { nights } = await run('sleep', { start_date: DAY, end_date: DAY });
  assert.deepEqual([nights[0].woke_on, nights[0].to], [DAY, '2026-12-20 05:00']);
});

test('heart rate that arrives as 0 is not measured, so it shows as missing', async () => {
  pretendGoogle({ 'daily-resting-heart-rate': () => [restingPoint(FITBIT, DAY, 58), restingPoint(APPLE, DAY, 0)] });
  const { resting_heart_rate: table } = await run('compare_daily', { metrics: ['resting_heart_rate'], start_date: DAY, end_date: DAY });
  const [day] = table.days;
  assert.equal(day.readings.find((r) => r.source === A).value, null);
  assert.equal(day.readings.find((r) => r.source === F).value, 58);
  assert.equal(day.difference, undefined);
  const workout = { dataSource: APPLE, exercise: { interval: { startTime: '2026-12-20T10:00:00Z', endTime: '2026-12-20T10:30:00Z' }, metricsSummary: { averageHeartRateBeatsPerMinute: '0' } } };
  assert.equal(workoutList([workout], DAY, DAY, 'UTC')[0].average_bpm, null);
});

test('a real zero is still a zero', async () => {
  pretendGoogle({ steps: () => [stepsPoint(FITBIT, DAY, 9, 0), stepsPoint(APPLE, DAY, 9, 20)] });
  const { steps } = await run('compare_daily', { metrics: ['steps'], start_date: DAY, end_date: DAY });
  assert.equal(steps.days[0].readings.find((r) => r.source === F).value, 0);
});

test('two unfamiliar devices keep separate names and are never added together', async () => {
  pretendGoogle({ steps: () => [stepsPoint({ platform: 'NEW_WATCH' }, DAY, 9, 3000), stepsPoint({ platform: 'NEW_RING' }, DAY, 18, 4000)] });
  const { steps } = await run('compare_daily', { metrics: ['steps'], start_date: DAY, end_date: DAY });
  assert.deepEqual(steps.days[0].readings.map((r) => [r.source, r.value]), [['Unknown source · NEW_RING', 4000], ['Unknown source · NEW_WATCH', 3000]]);
  assert.equal(describeSource({ platform: 'PLATFORM_UNSPECIFIED' }).label, 'Unknown source');
});

test('readings with no device named at all come with a warning', async () => {
  pretendGoogle({ steps: () => [stepsPoint({}, DAY, 9, 3000)] });
  const { steps } = await run('compare_daily', { metrics: ['steps'], start_date: DAY, end_date: DAY });
  assert.match(steps.warnings.join(' '), /may come from more than one/);
});

test('a wearable that sent nothing is named as missing, even for a single day', async () => {
  pretendGoogle({ steps: () => [stepsPoint(FITBIT, DAY, 9, 5200)], 'heart-rate': heartRateEvery(3600) });
  const { steps } = await run('compare_daily', { metrics: ['steps'], start_date: DAY, end_date: DAY });
  assert.match(steps.warnings.join(' '), /Apple Health sent nothing for this\. That means unknown, not zero/);
  assert.doesNotMatch(steps.warnings.join(' '), /Fitbit sent nothing/);
  assert.match((await run('compare_heart_rate', { date: DAY })).warnings.join(' '), /Apple Health sent nothing/);
});

test('sleep: Fitbit sleep copied into Apple Health is called a duplicate', async () => {
  pretendGoogle({ sleep: () => [sleepPoint(FITBIT, DAY, 410), sleepPoint(COPY, DAY, 410)] });
  assert.match((await run('sleep', { start_date: DAY, end_date: DAY })).warnings.join(' '), /duplicate/);
  pretendGoogle({ sleep: () => [sleepPoint(FITBIT, DAY, 410), sleepPoint(APPLE, DAY, 400)] });
  assert.deepEqual((await run('sleep', { start_date: DAY, end_date: DAY })).warnings, []);
});

/** `perDay` Fitbit readings on each day from 20 to 24 Dec, and one Apple reading on the 18th. */
const quietWatch = (perDay) => (from, to) => {
  const out = [];
  for (const d of ['2026-12-24', '2026-12-23', '2026-12-22', '2026-12-21', DAY]) if (d >= from && d < to) out.push(...Array(perDay).fill(stepsPoint(FITBIT, d, 9, 1)));
  if (from <= '2026-12-18' && to > '2026-12-18') out.push(stepsPoint(APPLE, '2026-12-18', 9, 870));
  return out;
};

test('sources_status: a watch that went quiet is not hidden by a busy Fitbit', async () => {
  pretendGoogle({ steps: quietWatch(1200) });
  const status = await run('sources_status', { days: 7 });
  assert.equal(status.data.steps.find((s) => s.source === A).newest_day, '2026-12-18');
  assert.deepEqual(status.warnings, []);
});

test('sources_status: if a single day is too full to read, it says a device may be missing', async () => {
  pretendGoogle({ steps: quietWatch(5000) });
  assert.match((await run('sources_status', { days: 7 })).warnings.join(' '), /steps: .*may be missing from this list/);
});
