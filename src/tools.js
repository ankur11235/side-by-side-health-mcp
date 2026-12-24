// tools.js — the questions Claude is allowed to ask this server.
// Every tool only reads. There is no tool that writes, deletes or sends data anywhere.

import { listDataPoints } from './google.js';
import {
  DAILY_METRICS, addDays, dailyTable, daysBetween, filterFor, freshness, heartRateByHour,
  hrvReport, isDate, sleepNights, todayIn, windowFilter, workoutList,
} from './compare.js';

export const SERVER_INSTRUCTIONS =
  'Read-only health data from Google Health, covering Fitbit and (if the person turned on sync in the Google Health iPhone app) Apple Health / Apple Watch. ' +
  'Rules when answering: (1) always say which source each number came from; (2) never add or average numbers from different sources into one figure; ' +
  '(3) a missing reading is unknown, not zero; (4) Apple Health data can arrive hours late, so check sources_status before saying a recent day is low; ' +
  '(5) never compare Fitbit HRV with Apple Watch HRV, they are different measurements; (6) this is wellness data, not a diagnosis.';

const dateProps = (maxDays) => ({
  start_date: { type: 'string', description: 'First day, YYYY-MM-DD. Default: 7 days ending today (or fewer if the limit is lower).' },
  end_date: { type: 'string', description: `Last day, YYYY-MM-DD, inclusive. Default: today. At most ${maxDays} days per call.` },
});

/** Work out the date range, applying defaults and the per-tool limit. */
function range(args, ctx, maxDays, defaultDays = Math.min(7, maxDays)) {
  const end = args.end_date ?? ctx.today;
  const start = args.start_date ?? addDays(end, -(defaultDays - 1));
  if (!isDate(start) || !isDate(end)) throw new UserError('Dates must look like 2026-12-24.');
  if (start > end) throw new UserError('start_date is after end_date.');
  if (daysBetween(start, end).length > maxDays) throw new UserError(`At most ${maxDays} days per call for this tool. Ask for a shorter range.`);
  return { start, end };
}

export class UserError extends Error {}

const TRUNCATED = 'Google had more readings than this server reads in one go, so totals for the earliest days may be too low. Ask for fewer days.';

// Google can stop answering a single question at about 5,000 readings without
// saying that more exist (seen on real data: a week of steps ended at exactly
// 5,000 with no next page). So interval metrics are asked for one day at a
// time, and any single answer this large is treated as possibly cut short.
export const SILENT_CEILING = 5000;
const DAY_PAGES = 3;
const SLICE_HOURS = 6;

/** True if this answer may not be everything Google holds for the question. */
const cutShort = (answer) => answer.truncated || answer.points.length >= SILENT_CEILING;

/**
 * Read an interval metric (steps, distance, energy) one day at a time, so a busy
 * week cannot crowd out its oldest days. A day that still comes back suspiciously
 * full is read again in four slices. Returns the points plus a Map of
 * day -> reason for every day that may still be incomplete.
 */
export async function listByDay(googleToken, metric, start, end) {
  const incomplete = new Map();
  const errors = [];
  const days = daysBetween(start, end);
  const perDay = await Promise.all(days.map(async (date) => {
    try {
      const whole = await listDataPoints(googleToken, metric.dataType, filterFor(metric.dataType, metric.kind, date, date), { maxPages: DAY_PAGES });
      if (!cutShort(whole)) return whole.points;
      const slices = [];
      for (let hour = 0; hour < 24; hour += SLICE_HOURS) {
        const part = await listDataPoints(googleToken, metric.dataType, windowFilter(metric.dataType, date, hour, hour + SLICE_HOURS), { maxPages: DAY_PAGES });
        if (cutShort(part)) incomplete.set(date, 'Google held more readings than this server could read');
        slices.push(...part.points);
      }
      return slices;
    } catch (error) {
      errors.push(error);
      incomplete.set(date, 'reading this day failed: ' + error.message);
      return [];
    }
  }));
  if (errors.length === days.length) throw errors[0]; // nothing at all could be read
  return { points: perDay.flat(), incomplete };
}

/** Mark the affected days in the table and say so by name. */
function flagIncomplete(table, incomplete) {
  if (!incomplete.size) return;
  for (const row of table.days) {
    if (!incomplete.has(row.date)) continue;
    row.incomplete = true;
    row.note = `INCOMPLETE DAY: ${incomplete.get(row.date)}. Totals for this day may be too low.`;
    delete row.difference; // a gap worked out from a partial total would mislead
  }
  const names = [...incomplete.keys()].sort().join(', ');
  table.warnings.push(`A limit was reached, so these days may be incomplete and their totals too low: ${names}. Other days are complete. Ask for an affected day on its own to try again.`);
}

export const TOOLS = [
  {
    name: 'sources_status',
    description:
      'Start here. Shows which devices and apps (Fitbit, Apple Health, others) have sent each kind of data in the last few days, and how old the newest reading from each one is. ' +
      'Use it to tell "the Apple Watch recorded nothing" apart from "the Apple Watch data has not arrived yet".',
    inputSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 7, description: 'How many days back to look. Default 3.' } }, additionalProperties: false },
    async run(args, ctx) {
      const days = Number.isInteger(args.days) ? Math.min(7, Math.max(1, args.days)) : 3;
      const start = addDays(ctx.today, -(days - 1));
      const checks = [
        ['steps', 'steps', 'steps', 'interval'],
        ['resting_heart_rate', 'daily-resting-heart-rate', 'dailyRestingHeartRate', 'daily'],
        ['hrv_nightly', 'daily-heart-rate-variability', 'dailyHeartRateVariability', 'daily'],
        ['hrv_spot_readings', 'heart-rate-variability', 'heartRateVariability', 'sample'],
        ['sleep', 'sleep', 'sleep', 'sleep'],
        ['workouts', 'exercise', 'exercise', 'session'],
      ];
      const data = {};
      await Promise.all(checks.map(async ([label, dataType, field, kind]) => {
        try {
          // Newest readings come first, so one page is enough to judge freshness.
          const { points } = await listDataPoints(ctx.googleToken, dataType, filterFor(dataType, kind, start, ctx.today), { maxPages: 1 });
          data[label] = points.length ? freshness(points, field, kind, ctx.now) : 'no readings from any source in this period';
        } catch (error) {
          data[label] = { error: error.message };
        }
      }));
      return {
        period: { from: start, to: ctx.today },
        data,
        if_apple_health_is_missing_or_old:
          'Apple Watch data reaches Google only when the Google Health iPhone app uploads it. Open that app and pull down on the Today tab to force a sync. ' +
          'If Apple Health never appears, turn it on in the app under Connections > Apps and services > Apple Health.',
      };
    },
  },
  {
    name: 'compare_daily',
    description:
      'Daily totals shown side by side, one reading per source (for example Fitbit next to Apple Health), with the gap between them. ' +
      'Metrics: steps, distance, active_energy, resting_heart_rate. Sources are never merged, and a source with no data shows as missing, not zero.',
    inputSchema: {
      type: 'object',
      properties: {
        metrics: { type: 'array', items: { type: 'string', enum: Object.keys(DAILY_METRICS) }, description: 'Which metrics. Default: steps and resting_heart_rate.' },
        ...dateProps(7),
      },
      additionalProperties: false,
    },
    async run(args, ctx) {
      const { start, end } = range(args, ctx, 7);
      const wanted = Array.isArray(args.metrics) && args.metrics.length ? [...new Set(args.metrics)] : ['steps', 'resting_heart_rate'];
      const result = { period: { from: start, to: end } };
      await Promise.all(wanted.map(async (name) => {
        const metric = DAILY_METRICS[name];
        if (!metric) {
          result[name] = { error: 'Unknown metric. Choose from: ' + Object.keys(DAILY_METRICS).join(', ') };
          return;
        }
        try {
          let points;
          let incomplete = new Map();
          if (metric.kind === 'interval') {
            ({ points, incomplete } = await listByDay(ctx.googleToken, metric, start, end));
          } else {
            // One small reading per source per day: a single question is enough.
            const all = await listDataPoints(ctx.googleToken, metric.dataType, filterFor(metric.dataType, metric.kind, start, end), { maxPages: 6 });
            points = all.points;
            if (cutShort(all)) for (const date of daysBetween(start, end)) incomplete.set(date, 'Google held more readings than this server could read');
          }
          const table = dailyTable(points, metric, start, end, ctx.today);
          flagIncomplete(table, incomplete);
          if (!table.sources.length) table.warnings.push('No source sent this metric in this period.');
          result[name] = table;
        } catch (error) {
          result[name] = { error: error.message }; // one failing metric does not sink the others
        }
      }));
      return result;
    },
  },
  {
    name: 'compare_heart_rate',
    description: 'Heart rate through one day, hour by hour, with each source in its own column (average, lowest, highest). Good for checking whether two wearables agree during a workout or overnight.',
    inputSchema: { type: 'object', properties: { date: { type: 'string', description: 'The day, YYYY-MM-DD. Default: today.' } }, additionalProperties: false },
    async run(args, ctx) {
      const date = args.date ?? ctx.today;
      if (!isDate(date)) throw new UserError('date must look like 2026-12-24.');
      const { points, truncated } = await listDataPoints(ctx.googleToken, 'heart-rate', filterFor('heart-rate', 'sample', date, date), { maxPages: 8 });
      const table = heartRateByHour(points, date);
      table.warnings = truncated ? ['Google had more heart rate readings than this server reads in one go; the early hours of the day may be missing or thin.'] : [];
      if (!table.sources.length) table.warnings.push('No source sent heart rate for this day.');
      return table;
    },
  },
  {
    name: 'hrv',
    description:
      'Heart rate variability, kept in separate lists by how it was measured: Fitbit nightly RMSSD, and spot readings (Apple Watch uses SDNN). ' +
      'The lists are deliberately not compared with each other, because the numbers do not mean the same thing.',
    inputSchema: { type: 'object', properties: dateProps(31), additionalProperties: false },
    async run(args, ctx) {
      const { start, end } = range(args, ctx, 31, 14);
      const [nightly, samples] = await Promise.all([
        listDataPoints(ctx.googleToken, 'daily-heart-rate-variability', filterFor('daily-heart-rate-variability', 'daily', start, end)),
        listDataPoints(ctx.googleToken, 'heart-rate-variability', filterFor('heart-rate-variability', 'sample', start, end)),
      ]);
      const report = hrvReport(nightly.points, samples.points, start, end);
      return { period: { from: start, to: end }, ...report, warnings: nightly.truncated || samples.truncated ? [TRUNCATED] : [] };
    },
  },
  {
    name: 'sleep',
    description: 'Sleep sessions listed by the morning you woke up, one entry per source, so a night tracked by both Fitbit and Apple Watch appears twice, side by side, with time asleep and stages.',
    inputSchema: { type: 'object', properties: dateProps(14), additionalProperties: false },
    async run(args, ctx) {
      const { start, end } = range(args, ctx, 14);
      const { points, truncated } = await listDataPoints(ctx.googleToken, 'sleep', filterFor('sleep', 'sleep', start, end), { maxPages: 4 });
      return {
        period: { from: start, to: end },
        nights: sleepNights(points, start, end, ctx.timeZone),
        note: 'Devices decide sleep stages with their own methods, so stage minutes from two sources often differ. Total time asleep is the fairest thing to compare.',
        warnings: truncated ? [TRUNCATED] : [],
      };
    },
  },
  {
    name: 'workouts',
    description: 'Workout sessions with the source of each one. A workout recorded on both wearables appears as two entries so they can be compared.',
    inputSchema: { type: 'object', properties: dateProps(31), additionalProperties: false },
    async run(args, ctx) {
      const { start, end } = range(args, ctx, 31, 14);
      const { points, truncated } = await listDataPoints(ctx.googleToken, 'exercise', filterFor('exercise', 'session', start, end), { maxPages: 4 });
      return { period: { from: start, to: end }, workouts: workoutList(points, start, end, ctx.timeZone), warnings: truncated ? [TRUNCATED] : [] };
    },
  },
];

export function makeContext(env, googleToken, now = Date.now()) {
  return { googleToken, now, timeZone: env.TIMEZONE, today: todayIn(env.TIMEZONE, now) };
}
