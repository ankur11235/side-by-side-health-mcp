// Overlapping readings under one source name are counted once. Made-up numbers only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DAILY_METRICS, countOnce, dailyTable } from '../src/compare.js';
import { FITBIT } from './fixtures.js';

// What Google sends for both an iPhone and an Apple Watch: one name, no device.
const APPLE_BOTH = { platform: 'HEALTH_KIT', application: { packageName: 'com.apple.health' } };
const A = 'Apple Health · com.apple.health';
const F = 'Fitbit · Charge 6';
const DAY = '2026-12-24';

const clock = (minute) => `${DAY}T${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}:00Z`;
/** A reading from minute `from` to minute `to` of the day (540 is 09:00). */
const reading = (source, field, amount, from, to) => ({
  dataSource: source,
  [field]: { ...amount, interval: { startTime: clock(from), endTime: clock(to), civilStartTime: { date: { year: 2026, month: 12, day: 24 }, time: { hours: Math.floor(from / 60), minutes: from % 60 } } } },
});
const steps = (source, count, from, to) => reading(source, 'steps', { count: String(count) }, from, to);
const table = (points, metric = 'steps') => dailyTable(points, DAILY_METRICS[metric], DAY, DAY, '2026-12-30');
const cell = (t, label) => t.days[0].readings.find((r) => r.source === label);

test('readings that do not overlap give exactly the plain sum, with no estimate', () => {
  // The second starts the moment the first ends: that is not an overlap.
  const t = table([steps(APPLE_BOTH, 101, 540, 550), steps(APPLE_BOTH, 57, 550, 555), steps(APPLE_BOTH, 33, 600, 601)]);
  assert.deepEqual(cell(t, A), { source: A, value: 191, readings: 3 });
  assert.deepEqual(t.warnings, []);
});

test('exact duplicates are counted once', () => {
  const t = table([steps(APPLE_BOTH, 100, 540, 550), steps(APPLE_BOTH, 100, 540, 550), steps(APPLE_BOTH, 40, 600, 605)]);
  const c = cell(t, A);
  assert.equal(c.value, 140);
  assert.equal(c.estimate, true);
  assert.equal(c.raw_sum, 240);
  assert.equal(c.readings, 3);
});

test('a partial overlap counts the shared minutes once, at the higher rate', () => {
  // 09:00-09:10 at 10 a minute, 09:05-09:15 at 5 a minute: 50 + 50 + 25.
  const t = table([steps(APPLE_BOTH, 100, 540, 550), steps(APPLE_BOTH, 50, 545, 555)]);
  assert.equal(cell(t, A).value, 125);
  assert.equal(cell(t, A).raw_sum, 150);
});

test('a long reading over many short ones takes the higher of the two in each stretch', () => {
  // The hour holds 600 (10 a minute). A busy ten minutes at 20 a minute wins; a quiet ten at 5 a minute loses.
  const t = table([steps(APPLE_BOTH, 600, 540, 600), steps(APPLE_BOTH, 200, 540, 550), steps(APPLE_BOTH, 50, 570, 580)]);
  assert.equal(cell(t, A).value, 700);
  assert.equal(cell(t, A).raw_sum, 850);
});

test('Fitbit is unchanged, and the difference uses the estimate', () => {
  const fitbit = [steps(FITBIT, 80, 540, 550), steps(FITBIT, 20, 550, 560)];
  const apple = [steps(APPLE_BOTH, 100, 540, 550), steps(APPLE_BOTH, 100, 540, 550)];
  const alone = table(fitbit);
  const both = table([...fitbit, ...apple]);
  assert.deepEqual(cell(both, F), cell(alone, F));
  assert.deepEqual(cell(both, F), { source: F, value: 100, readings: 2 });
  assert.equal(cell(both, A).value, 100);
  assert.equal(both.days[0].difference[`${A} minus ${F}`], 0);
});

test('the warning names the day, says the value is an estimate, and no longer says "could be too high"', () => {
  const t = table([steps(APPLE_BOTH, 100, 540, 550), steps(APPLE_BOTH, 50, 545, 555)]);
  assert.equal(t.warnings.length, 1);
  assert.match(t.warnings[0], new RegExp(`${A} has overlapping readings on ${DAY}`));
  assert.match(t.warnings[0], /counted once/);
  assert.match(t.warnings[0], /estimate/);
  assert.doesNotMatch(t.warnings[0], /could be too high/);
  assert.match(cell(t, A).note, /Estimate/);
});

test('distance and active energy are counted once in the same way', () => {
  const km = table([reading(APPLE_BOTH, 'distance', { millimeters: '1000000' }, 540, 550), reading(APPLE_BOTH, 'distance', { millimeters: '1000000' }, 540, 550)], 'distance');
  assert.equal(cell(km, A).value, 1);
  assert.equal(cell(km, A).raw_sum, 2);
  const kcal = table([reading(APPLE_BOTH, 'activeEnergyBurned', { kcal: 30 }, 540, 550), reading(APPLE_BOTH, 'activeEnergyBurned', { kcal: 12.5 }, 545, 555)], 'active_energy');
  assert.equal(cell(kcal, A).value, 36.3); // 15 + 15 + 6.25
  assert.equal(cell(kcal, A).raw_sum, 42.5);
});

test('a reading with no usable length is added as it is', () => {
  const at = Date.parse(clock(540));
  assert.equal(countOnce([[at, at + 600000, 100], [at, at + 600000, 100], [at, at, 7], [NaN, NaN, 3]]), 110);
});

test('an overlap that does not change the rounded total is not an estimate and raises no warning', () => {
  // One Fitbit: two distance readings share a second. Counting once gives the same 2 km as plain adding.
  const at = (ms) => new Date(Date.parse(clock(540)) + ms).toISOString();
  const km = (from, to) => ({ dataSource: FITBIT, distance: { millimeters: '1000000', interval: { startTime: at(from), endTime: at(to), civilStartTime: { date: { year: 2026, month: 12, day: 24 }, time: { hours: 9 } } } } });
  const t = table([km(0, 600000), km(599000, 1200000)], 'distance');
  assert.deepEqual(cell(t, F), { source: F, value: 2, readings: 2 });
  assert.deepEqual(t.warnings, []);
});
