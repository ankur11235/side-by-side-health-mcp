// compare.js — the part that makes this project different.
//
// Pure functions only: data points in, a side-by-side table out. No network,
// no secrets, so every rule here can be tested with made-up numbers.
//
// The three rules:
//   1. Every number carries the name of the device or app that measured it.
//   2. Numbers from different sources are placed next to each other, never
//      added together or silently merged.
//   3. "No data" is shown as missing, never as zero.

const PLATFORM_NAMES = {
  FITBIT: ['fitbit', 'Fitbit'],
  FITBIT_WEB_API: ['fitbit', 'Fitbit (web API app)'],
  HEALTH_KIT: ['apple_health', 'Apple Health'],
  HEALTH_CONNECT: ['health_connect', 'Health Connect'],
  FIT: ['google_fit', 'Google Fit'],
  NEST: ['nest', 'Nest'],
  GOOGLE_WEB_API: ['api_app', 'Google Health API app'],
  GOOGLE_PARTNER_INTEGRATION: ['partner', 'Partner integration'],
};

/** Turn Google's dataSource object into a family and a label a person can read. */
export function describeSource(dataSource = {}) {
  const platform = dataSource.platform || 'PLATFORM_UNSPECIFIED';
  const [family, name] = PLATFORM_NAMES[platform] || ['unknown', 'Unknown source'];
  const device = dataSource.device?.displayName;
  const app = dataSource.application?.packageName;
  // Keep the name Google gave a platform we don't know, so two unfamiliar devices are never added together.
  const unfamiliar = family === 'unknown' && platform !== 'PLATFORM_UNSPECIFIED' ? platform : null;
  const label = [name, unfamiliar, device || app].filter(Boolean).join(' · ');
  // Google Health also writes Fitbit data INTO Apple Health. If such a reading
  // ever comes back to us marked as Apple Health, it is a copy, not a second opinion.
  const echo = platform === 'HEALTH_KIT' && /fitbit|com\.google/i.test(app || '');
  return { family, label, platform, echo };
}

/** One warning for each source that is really Fitbit data copied into Apple Health. */
export function echoWarnings(points) {
  const copies = points.map((p) => describeSource(p.dataSource)).filter((s) => s.echo).map((s) => s.label);
  return [...new Set(copies)].map((label) => `${label} looks like Fitbit data that Google copied into Apple Health and back. Treat it as a duplicate, not as a second measurement.`);
}

/**
 * Name whichever of the two wearables sent nothing, so it is not silently left
 * out. A copy of Fitbit data inside Apple Health does not count as Apple's own.
 */
export function absentWearables(points) {
  const present = new Set(points.map((p) => describeSource(p.dataSource)).filter((s) => !s.echo).map((s) => s.family));
  if (!points.length) return []; // the tools already say that no source sent anything
  return [['fitbit', 'Fitbit'], ['apple_health', 'Apple Health']]
    .filter(([family]) => !present.has(family))
    .map(([, name]) => `${name} sent nothing for this. That means unknown, not zero: it may not have been worn, connected or synced yet.`);
}

/** A real heart rate, or null. A 0 is how an unset number arrives, not a measurement. */
export function bpmValue(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

// What we can compare day by day. `dataType` is the name in Google's URL,
// `field` is the key inside each data point, `kind` decides where the time is.
export const DAILY_METRICS = {
  steps: { dataType: 'steps', field: 'steps', kind: 'interval', unit: 'steps', combine: 'sum', value: (p) => Number(p.count) },
  distance: { dataType: 'distance', field: 'distance', kind: 'interval', unit: 'km', combine: 'sum', value: (p) => Number(p.millimeters) / 1e6 },
  active_energy: { dataType: 'active-energy-burned', field: 'activeEnergyBurned', kind: 'interval', unit: 'kcal', combine: 'sum', value: (p) => Number(p.kcal) },
  resting_heart_rate: { dataType: 'daily-resting-heart-rate', field: 'dailyRestingHeartRate', kind: 'daily', unit: 'bpm', combine: 'average', value: (p) => bpmValue(p.beatsPerMinute) ?? NaN },
};

// ---- dates -----------------------------------------------------------------

const pad = (n) => String(n).padStart(2, '0');

export function isDate(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const d = new Date(text + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

export function addDays(date, days) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(start, end) {
  const out = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Today's date where the person lives (the server itself runs on UTC). */
export function todayIn(timeZone, now = Date.now()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
  } catch {
    return new Date(now).toISOString().slice(0, 10);
  }
}

function civilDate(civil) {
  const d = civil?.date || civil;
  return d?.year ? `${d.year}-${pad(d.month)}-${pad(d.day)}` : null;
}

/**
 * Local clock time ("2026-12-20 07:05") of one end of a session.
 * Google documents civilStartTime / civilEndTime as output-only extras, and real
 * sleep sessions can arrive without them, so there are three ways to get here:
 *   1. the civil time, as an object or as text;
 *   2. the instant plus the UTC offset recorded with it (e.g. "19800s");
 *   3. the instant shown in the person's own time zone.
 */
export function civilClock(civil, instant, offset, timeZone) {
  if (typeof civil === 'string') {
    const m = civil.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}):(\d{2}))?/);
    if (m) return `${m[1]} ${m[2] || '00'}:${m[3] || '00'}`;
  }
  const date = civilDate(civil);
  if (date) {
    const t = civil.time || {};
    return `${date} ${pad(t.hours || 0)}:${pad(t.minutes || 0)}`;
  }
  const ms = Date.parse(instant);
  if (Number.isNaN(ms)) return null;
  const seconds = parseFloat(offset);
  if (Number.isFinite(seconds)) return new Date(ms + seconds * 1000).toISOString().slice(0, 16).replace('T', ' ');
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .formatToParts(new Date(ms)).map((p) => [p.type, p.value]),
    );
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}` + (timeZone ? '' : ' UTC');
  } catch {
    return new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  }
}

/**
 * Fallback when Google gives an instant plus an offset like "19800s" instead of
 * a local date. With no offset either, use the person's own time zone.
 */
function localDateOf(instant, offset, timeZone) {
  const ms = Date.parse(instant);
  if (Number.isNaN(ms)) return null;
  if (!Number.isFinite(parseFloat(offset))) return todayIn(timeZone, ms);
  return new Date(ms + (parseFloat(offset) || 0) * 1000).toISOString().slice(0, 10);
}

/** Which calendar day (in the wearer's own time zone) a reading belongs to. */
export function dayOf(kind, body, timeZone) {
  if (kind === 'daily') return civilDate(body.date);
  if (kind === 'sample') return civilDate(body.sampleTime?.civilTime) || localDateOf(body.sampleTime?.physicalTime, body.sampleTime?.utcOffset, timeZone);
  if (kind === 'sleep') return civilDate(body.interval?.civilEndTime) || localDateOf(body.interval?.endTime, body.interval?.endUtcOffset, timeZone);
  return civilDate(body.interval?.civilStartTime) || localDateOf(body.interval?.startTime, body.interval?.startUtcOffset, timeZone);
}

/** The moment a reading was taken, for "how fresh is this source" checks. */
export function instantOf(kind, body) {
  if (kind === 'daily') return null;
  if (kind === 'sample') return body.sampleTime?.physicalTime || null;
  return body.interval?.endTime || body.interval?.startTime || null;
}

export function filterFor(dataType, kind, start, endInclusive) {
  const name = dataType.replace(/-/g, '_');
  const end = addDays(endInclusive, 1);
  const field =
    kind === 'daily' ? `${name}.date`
    : kind === 'sample' ? `${name}.sample_time.civil_time`
    : kind === 'sleep' ? 'sleep.interval.civil_end_time'
    : `${name}.interval.civil_start_time`;
  return `${field} >= "${start}" AND ${field} < "${end}"`;
}

/**
 * Filter for one slice of one day of an interval or sample metric, e.g. hours 6 to 12.
 * Google accepts "YYYY-MM-DD[THH:mm:ss]" for civil_start_time. The same shape for a
 * sample's civil_time has not been tried on real data; if Google refuses it, readDay
 * in tools.js keeps the first answer and says the day may be incomplete.
 */
export function windowFilter(dataType, date, fromHour, toHour, kind = 'interval') {
  const field = `${dataType.replace(/-/g, '_')}.${kind === 'sample' ? 'sample_time.civil_time' : 'interval.civil_start_time'}`;
  const from = `${date}T${pad(fromHour)}:00:00`;
  const to = toHour >= 24 ? addDays(date, 1) : `${date}T${pad(toHour)}:00:00`;
  return `${field} >= "${from}" AND ${field} < "${to}"`;
}

// ---- side-by-side table ----------------------------------------------------

const round = (n, places = 1) => Math.round(n * 10 ** places) / 10 ** places;

const recentNote = (date, today) =>
  today && date >= addDays(today, -1) ? 'Recent day: Apple Health readings can arrive hours late, so this may still change.' : null;

/**
 * Build one row per day with one reading per source.
 * points: raw data points from Google. metric: an entry of DAILY_METRICS.
 */
export function dailyTable(points, metric, start, end, today, timeZone) {
  const sources = new Map(); // label -> { family, echo, days: Map(date -> {total, count, spans}) }, spans: [start, end, value]
  for (const point of points) {
    const body = point[metric.field];
    if (!body) continue;
    const value = metric.value(body);
    const date = dayOf(metric.kind, body, timeZone);
    if (!date || date < start || date > end) continue;
    const src = describeSource(point.dataSource);
    if (!sources.has(src.label)) sources.set(src.label, { ...src, days: new Map() });
    if (!Number.isFinite(value)) continue; // not measured: the source is listed, its day stays missing
    const days = sources.get(src.label).days;
    if (!days.has(date)) days.set(date, { total: 0, count: 0, spans: [] });
    const cell = days.get(date);
    cell.total += value;
    cell.count += 1;
    if (metric.kind === 'interval') cell.spans.push([Date.parse(body.interval?.startTime), Date.parse(body.interval?.endTime), value]);
  }

  const labels = [...sources.keys()].sort();
  const warnings = new Set();
  const rows = daysBetween(start, end).map((date) => {
    const readings = labels.map((label) => {
      const src = sources.get(label);
      const cell = src.days.get(date);
      if (!cell) return { source: label, value: null, note: 'no data (this is not the same as zero)' };
      if (metric.combine === 'sum' && hasOverlap(cell.spans)) {
        // Two devices under one name (an iPhone and an Apple Watch, say) would be added together.
        const whole = metric.unit === 'steps' ? 0 : 1;
        const once = round(countOnce(cell.spans), whole);
        // Readings can overlap by a moment without changing the total. Only a day whose total changes is an estimate.
        if (once !== round(cell.total, whole)) {
          warnings.add(`${label} has overlapping readings on ${date}. Two devices may be reporting under one name, so time covered twice is counted once, using the higher reading. That day's value is an estimate; raw_sum is what plain adding gives.`);
          return { source: label, value: once, estimate: true, raw_sum: round(cell.total), readings: cell.count, note: 'Estimate: overlapping readings were counted once.' };
        }
      }
      return { source: label, value: round(metric.combine === 'sum' ? cell.total : cell.total / cell.count), readings: cell.count };
    });
    const row = { date, readings };
    const present = readings.filter((r) => r.value !== null);
    if (present.length === 2 && sources.get(present[0].source).family !== sources.get(present[1].source).family) {
      const [a, b] = present;
      const mean = (a.value + b.value) / 2;
      row.difference = { [`${a.source} minus ${b.source}`]: round(a.value - b.value), percent_of_average: mean ? round((Math.abs(a.value - b.value) / mean) * 100) : 0 };
    }
    const note = recentNote(date, today);
    if (note) row.note = note;
    return row;
  });

  for (const warning of echoWarnings(points)) warnings.add(warning);
  if (sources.has('Unknown source')) warnings.add('Google did not say which device or app sent the readings under "Unknown source". They may come from more than one, so that total could be too high.');
  return { unit: metric.unit, per_day: metric.combine, sources: labels, days: rows, warnings: [...warnings] };
}

function hasOverlap(spans) {
  const sorted = spans.filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e)).sort((a, b) => a[0] - b[0]);
  let latestEnd = -Infinity;
  for (const [s, e] of sorted) {
    if (s < latestEnd) return true;
    latestEnd = Math.max(latestEnd, e);
  }
  return false;
}

/**
 * Add up readings of one source for one day, counting each stretch of time once.
 * A reading's amount is spread evenly over its own length. Where readings
 * overlap, the stretch counts at the highest of their rates, not at their sum.
 * Only used when hasOverlap() is true, so days without overlap keep their exact sum.
 */
export function countOnce(spans) {
  let total = 0;
  const placed = [];
  for (const [s, e, value] of spans) {
    // A reading without a usable length cannot be placed in time, so it is added as it is.
    if (Number.isFinite(s) && Number.isFinite(e) && e > s) placed.push({ s, e, rate: value / (e - s) });
    else total += value;
  }
  const edges = [...new Set(placed.flatMap((r) => [r.s, r.e]))].sort((a, b) => a - b);
  placed.sort((a, b) => a.s - b.s);
  let next = 0;
  let active = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const [from, to] = [edges[i], edges[i + 1]];
    while (next < placed.length && placed[next].s <= from) active.push(placed[next++]);
    active = active.filter((r) => r.e > from);
    if (active.length) total += Math.max(...active.map((r) => r.rate)) * (to - from);
  }
  return total;
}

// ---- heart rate variability -------------------------------------------------
// Fitbit reports RMSSD (measured through the night). Apple Watch reports SDNN
// (short spot checks through the day). They are different formulas run at
// different times, so a Fitbit 40 and an Apple 40 do not mean the same thing.
// This function keeps them in two separate lists and never subtracts them.

/**
 * A real HRV reading in milliseconds, or null. Google documents RMSSD as lying
 * in [1, 200], so a 0 is not a measurement: it is how an unset number arrives.
 * Missing must stay missing, never become 0 and never pull an average down.
 */
export function hrvValue(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function hrvReport(nightlyPoints, samplePoints, start, end, timeZone) {
  const buckets = { rmssd: new Map(), sdnn: new Map() };
  const add = (method, date, source, value) => {
    if (value === null) return;
    const key = date + '|' + source;
    const cell = buckets[method].get(key) || { date, source, total: 0, count: 0 };
    cell.total += value;
    cell.count += 1;
    buckets[method].set(key, cell);
  };
  // Which formula each source really reports, judged from its own spot readings.
  const methods = new Map(); // source label -> { rmssd: bool, sdnn: bool }
  for (const point of samplePoints) {
    const body = point.heartRateVariability;
    const date = body && dayOf('sample', body, timeZone);
    if (!date || date < start || date > end) continue;
    const src = describeSource(point.dataSource);
    // Apple Health holds only SDNN, so an RMSSD number on an Apple reading is not a measurement.
    const rmssd = src.platform === 'HEALTH_KIT' ? null : hrvValue(body.rootMeanSquareOfSuccessiveDifferencesMilliseconds);
    const sdnn = hrvValue(body.standardDeviationMilliseconds);
    const seen = methods.get(src.label) || { rmssd: false, sdnn: false };
    seen.rmssd ||= rmssd !== null;
    seen.sdnn ||= sdnn !== null;
    methods.set(src.label, seen);
    // Sorted by which formula the reading uses.
    add('rmssd', date, src.label, rmssd);
    add('sdnn', date, src.label, sdnn);
  }

  // Google's daily HRV summary is defined as RMSSD, but for a source that only
  // measures SDNN it comes back holding that source's SDNN numbers. Such a
  // summary goes in the SDNN list, never under an RMSSD name.
  const rmssdNightly = [];
  const sdnnDaily = [];
  for (const point of nightlyPoints) {
    const body = point.dailyHeartRateVariability;
    const date = body && civilDate(body.date);
    if (!date || date < start || date > end) continue;
    const src = describeSource(point.dataSource);
    const average = hrvValue(body.averageHeartRateVariabilityMilliseconds);
    const deep = hrvValue(body.deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds);
    const seen = methods.get(src.label);
    const sdnnOnly = src.platform === 'HEALTH_KIT' || (seen && seen.sdnn && !seen.rmssd);
    if (sdnnOnly) {
      if (average !== null) sdnnDaily.push({ date, source: src.label, sdnn_ms: average });
      continue;
    }
    if (average === null && deep === null) continue; // nothing measured: leave it out
    rmssdNightly.push({ date, source: src.label, rmssd_ms: average, deep_sleep_rmssd_ms: deep });
  }

  const flatten = (map, key) =>
    [...map.values()].sort(byDateThenSource).map((c) => ({ date: c.date, source: c.source, [key]: round(c.total / c.count), readings: c.count }));
  return {
    how_to_read:
      'RMSSD and SDNN are two different formulas, and Fitbit and Apple Watch also measure at different times of day. ' +
      'Compare each list only with itself over time (is my own trend going up or down?). Never subtract, average or rank a number from one list against the other. ' +
      'Apple Watch HRV is SDNN only. A null value means not measured, which is not the same as 0.',
    rmssd_nightly: rmssdNightly.sort(byDateThenSource),
    rmssd_spot_readings_daily_average: flatten(buckets.rmssd, 'average_rmssd_ms'),
    sdnn_spot_readings_daily_average: flatten(buckets.sdnn, 'average_sdnn_ms'),
    sdnn_daily_summary: sdnnDaily.sort(byDateThenSource),
  };
}

const byDateThenSource = (a, b) => a.date.localeCompare(b.date) || a.source.localeCompare(b.source);

// ---- heart rate through one day --------------------------------------------

export function heartRateByHour(points, date, timeZone) {
  const sources = new Map(); // label -> Map(hour -> {total,count,min,max})
  for (const point of points) {
    const body = point.heartRate;
    const bpm = body && bpmValue(body.beatsPerMinute);
    if (!bpm || dayOf('sample', body, timeZone) !== date) continue;
    const hour = Number(civilClock(body.sampleTime?.civilTime, body.sampleTime?.physicalTime, body.sampleTime?.utcOffset, timeZone).slice(11, 13));
    const label = describeSource(point.dataSource).label;
    if (!sources.has(label)) sources.set(label, new Map());
    const hours = sources.get(label);
    const cell = hours.get(hour) || { total: 0, count: 0, min: Infinity, max: -Infinity };
    cell.total += bpm;
    cell.count += 1;
    cell.min = Math.min(cell.min, bpm);
    cell.max = Math.max(cell.max, bpm);
    hours.set(hour, cell);
  }
  const labels = [...sources.keys()].sort();
  const hours = [];
  for (let hour = 0; hour < 24; hour++) {
    const readings = labels.map((label) => {
      const cell = sources.get(label).get(hour);
      return cell ? { source: label, average_bpm: round(cell.total / cell.count), min_bpm: cell.min, max_bpm: cell.max, readings: cell.count } : { source: label, average_bpm: null };
    });
    if (readings.some((r) => r.average_bpm !== null)) hours.push({ hour: pad(hour) + ':00', readings });
  }
  return { date, sources: labels, hours };
}

// ---- sleep and workouts -----------------------------------------------------

export function sleepNights(points, start, end, timeZone) {
  const nights = [];
  for (const point of points) {
    const body = point.sleep;
    const date = body && dayOf('sleep', body, timeZone);
    if (!date || date < start || date > end) continue;
    const stages = {};
    for (const stage of body.summary?.stagesSummary || []) stages[String(stage.type).toLowerCase() + '_minutes'] = Number(stage.minutes);
    nights.push({
      woke_on: date,
      source: describeSource(point.dataSource).label,
      from: civilClock(body.interval?.civilStartTime, body.interval?.startTime, body.interval?.startUtcOffset, timeZone),
      to: civilClock(body.interval?.civilEndTime, body.interval?.endTime, body.interval?.endUtcOffset, timeZone),
      minutes_asleep: body.summary?.minutesAsleep != null ? Number(body.summary.minutesAsleep) : null,
      minutes_awake: body.summary?.minutesAwake != null ? Number(body.summary.minutesAwake) : null,
      ...stages,
      nap: body.metadata?.nap === true,
    });
  }
  return nights.sort((a, b) => a.woke_on.localeCompare(b.woke_on) || a.source.localeCompare(b.source));
}

export function workoutList(points, start, end, timeZone) {
  const out = [];
  for (const point of points) {
    const body = point.exercise;
    const date = body && dayOf('session', body, timeZone);
    if (!date || date < start || date > end) continue;
    const m = body.metricsSummary || {};
    const seconds = parseFloat(body.activeDuration) || (Date.parse(body.interval?.endTime) - Date.parse(body.interval?.startTime)) / 1000;
    out.push({
      date,
      source: describeSource(point.dataSource).label,
      type: body.displayName || body.exerciseType || 'Workout',
      started: civilClock(body.interval?.civilStartTime, body.interval?.startTime, body.interval?.startUtcOffset, timeZone),
      minutes: Number.isFinite(seconds) ? round(seconds / 60) : null,
      distance_km: m.distanceMillimeters != null ? round(Number(m.distanceMillimeters) / 1e6, 2) : null,
      kcal: m.caloriesKcal != null ? round(Number(m.caloriesKcal)) : null,
      average_bpm: bpmValue(m.averageHeartRateBeatsPerMinute),
    });
  }
  return out.sort((a, b) => (a.started || a.date).localeCompare(b.started || b.date) || a.source.localeCompare(b.source));
}

// ---- which sources are sending data, and how fresh --------------------------

export function freshness(points, field, kind, now = Date.now(), timeZone) {
  const sources = new Map();
  for (const point of points) {
    const body = point[field];
    if (!body) continue;
    const label = describeSource(point.dataSource).label;
    const entry = sources.get(label) || { source: label, readings: 0, newest: null, newest_day: null };
    entry.readings += 1;
    const instant = instantOf(kind, body);
    if (instant && (!entry.newest || instant > entry.newest)) entry.newest = instant;
    const day = dayOf(kind, body, timeZone);
    if (day && (!entry.newest_day || day > entry.newest_day)) entry.newest_day = day;
    sources.set(label, entry);
  }
  return [...sources.values()].sort((a, b) => a.source.localeCompare(b.source)).map((entry) => {
    const out = { source: entry.source, readings: entry.readings, newest_day: entry.newest_day };
    if (entry.newest) {
      out.newest_reading = entry.newest;
      out.hours_old = round((now - Date.parse(entry.newest)) / 3_600_000);
    }
    return out;
  });
}
