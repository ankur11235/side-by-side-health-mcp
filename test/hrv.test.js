// Tests for a fault found on real data, reproduced with made-up readings only:
// Apple Watch HRV (SDNN) also showed up under RMSSD names, with 0 where a value
// was simply not measured.

import test from 'node:test';
import assert from 'node:assert/strict';
import { hrvReport, hrvValue } from '../src/compare.js';
import { APPLE, FITBIT, hrvSample, nightlyHrv } from './fixtures.js';

const F = 'Fitbit · Charge 6';
const A = 'Apple Health · Apple Watch';
const DAY = '2026-12-20';

/** An Apple reading as it arrived: SDNN set, RMSSD sent as 0 rather than left out. */
const appleSample = (hour, sdnn) => hrvSample(APPLE, DAY, hour, { standardDeviationMilliseconds: sdnn, rootMeanSquareOfSuccessiveDifferencesMilliseconds: 0 });
/** Google's daily summary for Apple: the SDNN number in the "average" field, deep-sleep RMSSD as 0. */
const appleDaily = (sdnn) => {
  const point = nightlyHrv(APPLE, DAY, sdnn);
  point.dailyHeartRateVariability.deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds = 0;
  return point;
};
const fitbitDaily = (rmssd, deep) => {
  const point = nightlyHrv(FITBIT, DAY, rmssd);
  if (deep !== undefined) point.dailyHeartRateVariability.deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds = deep;
  return point;
};

test('HRV: Apple Watch readings appear only as SDNN, never under an RMSSD name', () => {
  const report = hrvReport(
    [fitbitDaily(42.5, 38.2), appleDaily(55)],
    [appleSample(8, 60), appleSample(14, 50), hrvSample(FITBIT, DAY, 3, { rootMeanSquareOfSuccessiveDifferencesMilliseconds: 40 })],
    DAY, DAY,
  );
  assert.deepEqual(report.rmssd_nightly, [{ date: DAY, source: F, rmssd_ms: 42.5, deep_sleep_rmssd_ms: 38.2 }], 'Fitbit only, unchanged');
  assert.deepEqual(report.rmssd_spot_readings_daily_average, [{ date: DAY, source: F, average_rmssd_ms: 40, readings: 1 }], 'Fitbit only, unchanged');
  assert.deepEqual(report.sdnn_spot_readings_daily_average, [{ date: DAY, source: A, average_sdnn_ms: 55, readings: 2 }]);
  assert.deepEqual(report.sdnn_daily_summary, [{ date: DAY, source: A, sdnn_ms: 55 }]);
  for (const list of ['rmssd_nightly', 'rmssd_spot_readings_daily_average']) {
    assert.ok(!JSON.stringify(report[list]).includes('Apple'), list + ' holds nothing from Apple');
  }
  assert.ok(!/_ms":0[,}]/.test(JSON.stringify(report)), 'no reading is shown as 0');
});

test('HRV: a missing value is shown as missing and does not pull an average down', () => {
  const report = hrvReport(
    [fitbitDaily(42.5, 0)],
    [
      hrvSample(FITBIT, DAY, 2, { rootMeanSquareOfSuccessiveDifferencesMilliseconds: 40 }),
      hrvSample(FITBIT, DAY, 3, { rootMeanSquareOfSuccessiveDifferencesMilliseconds: 0 }),
      hrvSample(FITBIT, DAY, 4, { rootMeanSquareOfSuccessiveDifferencesMilliseconds: 50 }),
      hrvSample(FITBIT, DAY, 5, {}),
    ],
    DAY, DAY,
  );
  assert.deepEqual(report.rmssd_nightly, [{ date: DAY, source: F, rmssd_ms: 42.5, deep_sleep_rmssd_ms: null }]);
  assert.deepEqual(report.rmssd_spot_readings_daily_average, [{ date: DAY, source: F, average_rmssd_ms: 45, readings: 2 }], 'the average of 40 and 50, not of 40, 0, 50 and 0');
  assert.deepEqual(report.sdnn_spot_readings_daily_average, []);
});

test('HRV: a daily summary with nothing measured is left out', () => {
  const empty = nightlyHrv(FITBIT, DAY, 0);
  empty.dailyHeartRateVariability.deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds = 0;
  const report = hrvReport([empty, appleDaily(0)], [], DAY, DAY);
  assert.deepEqual(report.rmssd_nightly, []);
  assert.deepEqual(report.sdnn_daily_summary, []);
});

test('HRV: another source that only ever sends SDNN is treated the same way as Apple', () => {
  const ring = { platform: 'HEALTH_CONNECT', device: { displayName: 'Ring' } };
  const report = hrvReport(
    [nightlyHrv(ring, DAY, 48)],
    [hrvSample(ring, DAY, 8, { standardDeviationMilliseconds: 48, rootMeanSquareOfSuccessiveDifferencesMilliseconds: 0 })],
    DAY, DAY,
  );
  assert.deepEqual(report.rmssd_nightly, []);
  assert.deepEqual(report.sdnn_daily_summary, [{ date: DAY, source: 'Health Connect · Ring', sdnn_ms: 48 }]);
});

test('HRV: an RMSSD number on an Apple reading is ignored even when it is not 0', () => {
  const report = hrvReport([], [hrvSample(APPLE, DAY, 8, { standardDeviationMilliseconds: 60, rootMeanSquareOfSuccessiveDifferencesMilliseconds: 60 })], DAY, DAY);
  assert.deepEqual(report.rmssd_spot_readings_daily_average, []);
  assert.equal(report.sdnn_spot_readings_daily_average[0].average_sdnn_ms, 60);
});

test('HRV: what counts as a real reading', () => {
  assert.equal(hrvValue(42.5), 42.5);
  assert.equal(hrvValue('37'), 37, 'numbers sent as text still count');
  for (const missing of [0, '0', null, undefined, '', NaN, -3]) assert.equal(hrvValue(missing), null);
});
