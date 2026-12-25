// tools.js — the questions Claude is allowed to ask this server.
// Every tool only reads. There is no tool that writes, deletes or sends data anywhere.

import { dailyStepTotals, listDataPoints } from './google.js';
import {
  DAILY_METRICS, absentWearables, addDays, dailyTable, daysBetween, echoWarnings, filterFor, freshness, heartRateByHour,
  hrvReport, isDate, sleepNights, todayIn, windowFilter, workoutList,
} from './compare.js';
import { PAGE_MAX_DAYS, PAGE_MIN_DAYS, restingByDay, sleepByNight, stepsByDay, visitPage } from './summary.js';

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
  if (!isDate(end)) throw new UserError('Dates must look like 2026-12-24.');
  const start = args.start_date ?? addDays(end, -(defaultDays - 1));
  if (!isDate(start)) throw new UserError('Dates must look like 2026-12-24.');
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
 * Read everything Google holds for one day. A day that comes back suspiciously
 * full is read again in four slices. `reason` is set if it may still be incomplete.
 */
async function readDay(googleToken, dataType, kind, date) {
  const whole = await listDataPoints(googleToken, dataType, filterFor(dataType, kind, date, date), { maxPages: DAY_PAGES });
  if (!cutShort(whole)) return { points: whole.points, reason: null };
  const LIMIT = 'Google held more readings than this server could read';
  const points = [];
  let reason = null;
  try {
    for (let hour = 0; hour < 24; hour += SLICE_HOURS) {
      const part = await listDataPoints(googleToken, dataType, windowFilter(dataType, date, hour, hour + SLICE_HOURS, kind), { maxPages: DAY_PAGES });
      if (cutShort(part)) reason = LIMIT;
      points.push(...part.points);
    }
  } catch {
    return { points: whole.points, reason: LIMIT }; // keep the part we have, and say it is a part
  }
  return { points, reason };
}

/**
 * Read an interval metric (steps, distance, energy) one day at a time, so a busy
 * week cannot crowd out its oldest days. Returns the points plus a Map of
 * day -> reason for every day that may still be incomplete.
 */
export async function listByDay(googleToken, metric, start, end) {
  const incomplete = new Map();
  const errors = [];
  const days = daysBetween(start, end);
  const perDay = await Promise.all(days.map(async (date) => {
    try {
      const { points, reason } = await readDay(googleToken, metric.dataType, metric.kind, date);
      if (reason) incomplete.set(date, reason);
      return points;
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

// Sleep comes 25 sessions to a page, so a long range is read as three stretches
// side by side. Cloudflare's free plan allows 50 outgoing requests per question;
// this keeps the whole doctor-visit page under that even if every one is retried.
const SLEEP_STRETCH_DAYS = 30;
const SLEEP_STRETCH_PAGES = 6;

async function listSleep(googleToken, start, end) {
  const stretches = [];
  for (let from = start; from <= end; from = addDays(from, SLEEP_STRETCH_DAYS)) {
    const last = addDays(from, SLEEP_STRETCH_DAYS - 1);
    stretches.push([from, last < end ? last : end]);
  }
  const answers = await Promise.all(stretches.map(([a, b]) => listDataPoints(googleToken, 'sleep', filterFor('sleep', 'sleep', a, b), { maxPages: SLEEP_STRETCH_PAGES })));
  return { points: answers.flatMap((a) => a.points), truncated: answers.some((a) => a.truncated) };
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
      const warnings = [];
      await Promise.all(checks.map(async ([label, dataType, field, kind]) => {
        try {
          // Newest readings come first, so one page is usually enough to judge freshness.
          const first = await listDataPoints(ctx.googleToken, dataType, filterFor(dataType, kind, start, ctx.today), { maxPages: 1 });
          let { points } = first;
          if (cutShort(first)) {
            // A busy device can fill the page and hide one that went quiet days ago, so look at each day.
            const perDay = await Promise.all(daysBetween(start, ctx.today).map((date) => listDataPoints(ctx.googleToken, dataType, filterFor(dataType, kind, date, date), { maxPages: 1 })));
            points = perDay.flatMap((day) => day.points);
            if (perDay.some(cutShort)) warnings.push(`${label}: Google held more readings than this server could read, so a device that went quiet may be missing from this list.`);
          }
          data[label] = points.length ? freshness(points, field, kind, ctx.now, ctx.timeZone) : 'no readings from any source in this period';
        } catch (error) {
          data[label] = { error: error.message };
        }
      }));
      return {
        period: { from: start, to: ctx.today },
        data,
        warnings,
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
          const table = dailyTable(points, metric, start, end, ctx.today, ctx.timeZone);
          flagIncomplete(table, incomplete);
          if (!table.sources.length) table.warnings.push('No source sent this metric in this period.');
          if (!incomplete.size) table.warnings.push(...absentWearables(points)); // a failed read is not an absent device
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
      const { points, reason } = await readDay(ctx.googleToken, 'heart-rate', 'sample', date);
      const table = heartRateByHour(points, date, ctx.timeZone);
      table.warnings = reason ? [`INCOMPLETE DAY: ${reason}. Some hours may be missing or thin.`] : [];
      table.warnings.push(...echoWarnings(points), ...(reason ? [] : absentWearables(points)));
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
      const report = hrvReport(nightly.points, samples.points, start, end, ctx.timeZone);
      return { period: { from: start, to: end }, ...report, warnings: [...(cutShort(nightly) || cutShort(samples) ? [TRUNCATED] : []), ...echoWarnings([...nightly.points, ...samples.points])] };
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
        warnings: [...(truncated ? [TRUNCATED] : []), ...echoWarnings(points)],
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
      return { period: { from: start, to: end }, workouts: workoutList(points, start, end, ctx.timeZone), warnings: [...(truncated ? [TRUNCATED] : []), ...echoWarnings(points)] };
    },
  },
  {
    name: 'doctor_visit_page',
    description:
      'One page to bring to a doctor\'s appointment: the last 90 days (or 30 to 90 days of your choice) of sleep, resting heart rate and steps. ' +
      'Up to three main points on top, then blank lines to fill in by hand, then usual levels per source. ' +
      'Use it when someone asks for a health summary for a doctor, check-up or appointment.',
    inputSchema: {
      type: 'object',
      properties: {
        start_date: { type: 'string', description: `First day, YYYY-MM-DD. Default: ${PAGE_MAX_DAYS} days ending on end_date.` },
        end_date: { type: 'string', description: `Last day, YYYY-MM-DD, inclusive. Default and latest: yesterday, because today is not finished. The range must be ${PAGE_MIN_DAYS} to ${PAGE_MAX_DAYS} days. For an earlier period, give an earlier end_date.` },
      },
      additionalProperties: false,
    },
    async run(args, ctx) {
      const yesterday = addDays(ctx.today, -1);
      const wanted = isDate(args.end_date) && args.end_date > yesterday ? { ...args, end_date: yesterday } : { ...args, end_date: args.end_date ?? yesterday };
      const { start, end } = range(wanted, ctx, PAGE_MAX_DAYS, PAGE_MAX_DAYS);
      if (daysBetween(start, end).length < PAGE_MIN_DAYS) throw new UserError(`This page needs at least ${PAGE_MIN_DAYS} days, ending yesterday or earlier, to show what is usual.`);

      const errors = [];
      const read = async (work) => {
        try {
          return await work();
        } catch (error) {
          errors.push(error);
          return { error: error.message }; // one failing measure does not sink the page
        }
      };
      const [sleep, resting, steps] = await Promise.all([
        read(async () => {
          const all = await listSleep(ctx.googleToken, start, end);
          return { ...sleepByNight(all.points, start, end, ctx.timeZone), incomplete: cutShort(all) };
        }),
        read(async () => {
          const all = await listDataPoints(ctx.googleToken, 'daily-resting-heart-rate', filterFor('daily-resting-heart-rate', 'daily', start, end), { maxPages: 2 });
          return { ...restingByDay(all.points, start, end), incomplete: cutShort(all) };
        }),
        read(async () => {
          const all = await dailyStepTotals(ctx.googleToken, start, end);
          return { ...stepsByDay(all.rows, start, end), incomplete: all.truncated };
        }),
      ]);
      if (errors.length === 3) throw errors[0]; // nothing at all could be read
      return {
        period: { from: start, to: end },
        ...visitPage({ sleep, resting_heart_rate: resting, steps }, start, end),
        how_to_show_it:
          'Show the page as it is, with every source name and the "How to read this" part. Do not add a cause, a condition, a judgement such as good or bad, or advice. ' +
          'Do not combine rows or compare one device with another. Leave every "Fill in by hand" line blank, even if you know or could guess an answer: those are for a pen. ' +
          'If you turn the page into a file, keep it to one side of A4. Tell the person, outside the page, what left_off_the_page says. ' +
          'If they ask what something on the page means, say that is a question for the doctor.',
      };
    },
  },
];

export function makeContext(env, googleToken, now = Date.now()) {
  return { googleToken, now, timeZone: env.TIMEZONE, today: todayIn(env.TIMEZONE, now) };
}
