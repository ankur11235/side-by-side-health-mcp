import test from 'node:test';
import assert from 'node:assert/strict';
import { DAILY_METRICS, dailyTable, describeSource, filterFor, freshness, heartRateByHour, hrvReport, isDate, sleepNights, todayIn, workoutList, dayOf } from '../src/compare.js';
import { APPLE, FITBIT, hrPoint, hrvSample, nightlyHrv, restingPoint, sleepPoint, stepsPoint, workoutPoint } from './fixtures.js';

const F = 'Fitbit · Charge 6';
const A = 'Apple Health · Apple Watch';

test('every source gets a readable label', () => {
  assert.equal(describeSource(FITBIT).label, F);
  assert.equal(describeSource(APPLE).label, A);
  assert.equal(describeSource({ platform: 'HEALTH_KIT', application: { packageName: 'com.apple.health' } }).label, 'Apple Health · com.apple.health');
  assert.equal(describeSource({}).label, 'Unknown source');
  assert.equal(describeSource(undefined).family, 'unknown');
});

test('steps are totalled per source and placed side by side, never merged', () => {
  const points = [
    stepsPoint(FITBIT, '2026-12-20', 9, 500), stepsPoint(FITBIT, '2026-12-20', 10, 700),
    stepsPoint(APPLE, '2026-12-20', 9, 450), stepsPoint(APPLE, '2026-12-20', 10, 650),
  ];
  const table = dailyTable(points, DAILY_METRICS.steps, '2026-12-20', '2026-12-20', '2026-12-24');
  assert.deepEqual(table.sources, [A, F]);
  assert.deepEqual(table.days[0].readings.map((r) => [r.source, r.value]), [[A, 1100], [F, 1200]]);
  assert.equal(table.days[0].difference[`${A} minus ${F}`], -100);
  assert.equal(table.days[0].difference.percent_of_average, 8.7);
  assert.ok(!JSON.stringify(table).includes('2300'), 'the two sources are never added together');
});

test('a source with no data for a day is missing, not zero', () => {
  const points = [stepsPoint(FITBIT, '2026-12-20', 9, 500), stepsPoint(FITBIT, '2026-12-21', 9, 800), stepsPoint(APPLE, '2026-12-20', 9, 450)];
  const table = dailyTable(points, DAILY_METRICS.steps, '2026-12-20', '2026-12-21', '2026-12-24');
  const apple = table.days[1].readings.find((r) => r.source === A);
  assert.equal(apple.value, null);
  assert.match(apple.note, /not the same as zero/);
  assert.equal(table.days[1].difference, undefined, 'no gap is invented when one side is missing');
});

test('recent days carry a late-arrival note; older days do not', () => {
  const table = dailyTable([stepsPoint(FITBIT, '2026-12-24', 9, 5)], DAILY_METRICS.steps, '2026-12-22', '2026-12-24', '2026-12-24');
  assert.equal(table.days[0].note, undefined);
  assert.match(table.days[1].note, /arrive hours late/);
  assert.match(table.days[2].note, /arrive hours late/);
});

test('overlapping readings inside one source raise a warning', () => {
  const sameName = { platform: 'HEALTH_KIT', application: { packageName: 'com.apple.health' } };
  const points = [stepsPoint(sameName, '2026-12-20', 9, 100, 10), stepsPoint(sameName, '2026-12-20', 9, 90, 5)];
  const table = dailyTable(points, DAILY_METRICS.steps, '2026-12-20', '2026-12-20', '2026-12-24');
  assert.equal(table.warnings.length, 1);
  assert.match(table.warnings[0], /overlapping/);
});

test('Fitbit data echoed back through Apple Health is flagged as a duplicate', () => {
  const echo = { platform: 'HEALTH_KIT', application: { packageName: 'com.fitbit.FitbitMobile' } };
  const table = dailyTable([stepsPoint(echo, '2026-12-20', 9, 100)], DAILY_METRICS.steps, '2026-12-20', '2026-12-20', '2026-12-24');
  assert.match(table.warnings[0], /duplicate/);
});

test('resting heart rate is averaged, and two devices of the same family get no "difference"', () => {
  const other = { platform: 'FITBIT', device: { displayName: 'Pixel Watch 4' } };
  const table = dailyTable([restingPoint(FITBIT, '2026-12-20', 58), restingPoint(other, '2026-12-20', 60)], DAILY_METRICS.resting_heart_rate, '2026-12-20', '2026-12-20', '2026-12-24');
  assert.equal(table.days[0].readings.length, 2);
  assert.equal(table.days[0].difference, undefined);
});

test('HRV: RMSSD and SDNN stay in separate lists and are never compared', () => {
  const report = hrvReport(
    [nightlyHrv(FITBIT, '2026-12-20', 42.5)],
    [
      hrvSample(APPLE, '2026-12-20', 8, { standardDeviationMilliseconds: 60 }),
      hrvSample(APPLE, '2026-12-20', 14, { standardDeviationMilliseconds: 50 }),
      hrvSample(FITBIT, '2026-12-20', 3, { rootMeanSquareOfSuccessiveDifferencesMilliseconds: 40 }),
    ],
    '2026-12-20', '2026-12-20',
  );
  assert.deepEqual(report.rmssd_nightly, [{ date: '2026-12-20', source: F, rmssd_ms: 42.5, deep_sleep_rmssd_ms: null }]);
  assert.deepEqual(report.sdnn_spot_readings_daily_average, [{ date: '2026-12-20', source: A, average_sdnn_ms: 55, readings: 2 }]);
  assert.deepEqual(report.rmssd_spot_readings_daily_average, [{ date: '2026-12-20', source: F, average_rmssd_ms: 40, readings: 1 }]);
  assert.match(report.how_to_read, /Never subtract/);
  assert.ok(!('difference' in report));
});

test('heart rate by hour keeps one column per source', () => {
  const table = heartRateByHour([hrPoint(FITBIT, '2026-12-20', 9, 70), hrPoint(FITBIT, '2026-12-20', 9, 80), hrPoint(APPLE, '2026-12-20', 9, 78), hrPoint(APPLE, '2026-12-21', 9, 99)], '2026-12-20');
  assert.equal(table.hours.length, 1);
  assert.deepEqual(table.hours[0].readings, [
    { source: A, average_bpm: 78, min_bpm: 78, max_bpm: 78, readings: 1 },
    { source: F, average_bpm: 75, min_bpm: 70, max_bpm: 80, readings: 2 },
  ]);
});

test('sleep and workouts list each source separately', () => {
  const nights = sleepNights([sleepPoint(FITBIT, '2026-12-20', 400), sleepPoint(APPLE, '2026-12-20', 415)], '2026-12-20', '2026-12-20');
  assert.deepEqual(nights.map((n) => [n.source, n.minutes_asleep, n.deep_minutes, n.to]), [[A, 415, 60, '2026-12-20 07:00'], [F, 400, 60, '2026-12-20 07:00']]);
  const workouts = workoutList([workoutPoint(FITBIT, '2026-12-20', 18)], '2026-12-20', '2026-12-20');
  assert.deepEqual(workouts[0], { date: '2026-12-20', source: F, type: 'Run', started: '2026-12-20 18:00', minutes: 30, distance_km: 5, kcal: 320.4, average_bpm: 150 });
});

test('freshness reports how old each source is', () => {
  const now = Date.parse('2026-12-20T12:00:00Z');
  const rows = freshness([stepsPoint(FITBIT, '2026-12-20', 11, 5), stepsPoint(APPLE, '2026-12-20', 6, 5)], 'steps', 'interval', now);
  assert.deepEqual(rows.map((r) => [r.source, r.hours_old]), [[A, 6], [F, 1]]);
});

test('dates and filters', () => {
  assert.equal(isDate('2026-02-30'), false);
  assert.equal(isDate('2026-12-24'), true);
  assert.equal(todayIn('Asia/Kolkata', Date.parse('2026-12-24T20:00:00Z')), '2026-12-25');
  assert.equal(filterFor('steps', 'interval', '2026-12-20', '2026-12-21'), 'steps.interval.civil_start_time >= "2026-12-20" AND steps.interval.civil_start_time < "2026-12-22"');
  assert.equal(filterFor('daily-resting-heart-rate', 'daily', '2026-12-20', '2026-12-20'), 'daily_resting_heart_rate.date >= "2026-12-20" AND daily_resting_heart_rate.date < "2026-12-21"');
  assert.equal(filterFor('sleep', 'sleep', '2026-12-20', '2026-12-20'), 'sleep.interval.civil_end_time >= "2026-12-20" AND sleep.interval.civil_end_time < "2026-12-21"');
  // 20:00 UTC with a +5:30 offset is already the next day locally
  assert.equal(dayOf('interval', { interval: { startTime: '2026-12-20T20:00:00Z', startUtcOffset: '19800s' } }), '2026-12-21');
});
