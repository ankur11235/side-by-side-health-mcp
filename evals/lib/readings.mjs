// readings.mjs: turns the short, readable readings in cases/*.json into the
// shape Google sends. Made-up data only.
//
// In a case file every time is local time where the person lives (India, +05:30),
// because that is how the right answers were worked out.

const OFFSET_SECONDS = 19800; // +05:30

export const SOURCES = {
  fitbit: { platform: 'FITBIT', device: { displayName: 'Charge 6' } },
  watch: { platform: 'HEALTH_KIT', device: { displayName: 'Apple Watch' }, application: { packageName: 'com.apple.health' } },
  iphone: { platform: 'HEALTH_KIT', device: { displayName: 'iPhone' }, application: { packageName: 'com.apple.health' } },
  // Apple Health readings that arrive without saying which device took them.
  apple_no_device: { platform: 'HEALTH_KIT', application: { packageName: 'com.apple.health' } },
  // Fitbit data that was written into Apple Health and came back: a copy.
  fitbit_copy_in_apple: { platform: 'HEALTH_KIT', application: { packageName: 'com.fitbit.FitbitMobile' } },
};

// The names a person should see, written by hand.
export const LABELS = {
  fitbit: 'Fitbit · Charge 6',
  watch: 'Apple Health · Apple Watch',
  iphone: 'Apple Health · iPhone',
  apple_no_device: 'Apple Health · com.apple.health',
  fitbit_copy_in_apple: 'Apple Health · com.fitbit.FitbitMobile',
};

const localMs = (local) => Date.parse(local.replace(' ', 'T') + (local.length === 16 ? ':00Z' : 'Z')); // local clock read as if it were UTC
export const instant = (local) => new Date(localMs(local) - OFFSET_SECONDS * 1000).toISOString().replace('.000Z', 'Z');
const localText = (ms) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');

function civil(local) {
  const [d, t = '00:00'] = local.split(' ');
  const [year, month, day] = d.split('-').map(Number);
  const [hours, minutes] = t.split(':').map(Number);
  return { date: { year, month, day }, time: { hours, minutes } };
}

/**
 * How much Google says about local time, because real readings vary:
 *   "full" = local clock time and offset, "offset" = offset only, "bare" = neither.
 */
function interval(from, to, times) {
  const out = { startTime: instant(from), endTime: instant(to) };
  if (times !== 'bare') Object.assign(out, { startUtcOffset: OFFSET_SECONDS + 's', endUtcOffset: OFFSET_SECONDS + 's' });
  if (times === 'full') Object.assign(out, { civilStartTime: civil(from), civilEndTime: civil(to) });
  return out;
}

function sampleTime(at, times) {
  const out = { physicalTime: instant(at) };
  if (times !== 'bare') out.utcOffset = OFFSET_SECONDS + 's';
  if (times === 'full') out.civilTime = civil(at);
  return out;
}

const text = (n) => (n === undefined ? undefined : String(n)); // Google sends whole numbers as text

const SHAPES = {
  steps: (r, t) => ({ dataType: 'steps', sortAt: r.from, body: { steps: { count: text(r.count), interval: interval(r.from, r.to, t) } } }),
  distance: (r, t) => ({ dataType: 'distance', sortAt: r.from, body: { distance: { millimeters: text(r.metres * 1000), interval: interval(r.from, r.to, t) } } }),
  energy: (r, t) => ({ dataType: 'active-energy-burned', sortAt: r.from, body: { activeEnergyBurned: { kcal: r.kcal, interval: interval(r.from, r.to, t) } } }),
  resting_heart_rate: (r) => ({ dataType: 'daily-resting-heart-rate', sortAt: r.day, body: { dailyRestingHeartRate: { date: civil(r.day).date, beatsPerMinute: text(r.bpm) } } }),
  heart_rate: (r, t) => ({ dataType: 'heart-rate', sortAt: r.at, body: { heartRate: { beatsPerMinute: text(r.bpm), sampleTime: sampleTime(r.at, t) } } }),
  hrv_night: (r) => ({ dataType: 'daily-heart-rate-variability', sortAt: r.day, body: { dailyHeartRateVariability: { date: civil(r.day).date, averageHeartRateVariabilityMilliseconds: r.average, deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds: r.deep } } }),
  hrv_spot: (r, t) => ({ dataType: 'heart-rate-variability', sortAt: r.at, body: { heartRateVariability: { rootMeanSquareOfSuccessiveDifferencesMilliseconds: r.rmssd, standardDeviationMilliseconds: r.sdnn, sampleTime: sampleTime(r.at, t) } } }),
  // Sleep is looked up by when it ENDED, everything else by when it started.
  sleep: (r, t) => ({ dataType: 'sleep', sortAt: r.to, body: { sleep: { interval: interval(r.from, r.to, t), summary: { minutesAsleep: text(r.asleep), minutesAwake: text(r.awake), stagesSummary: Object.entries(r.stages || {}).map(([type, minutes]) => ({ type: type.toUpperCase(), minutes: text(minutes) })) }, metadata: r.nap === undefined ? {} : { nap: r.nap } } } }),
  workout: (r, t) => ({ dataType: 'exercise', sortAt: r.from, body: { exercise: { displayName: r.name, interval: interval(r.from, r.to, t), metricsSummary: { distanceMillimeters: r.metres === undefined ? undefined : r.metres * 1000, caloriesKcal: r.kcal, averageHeartRateBeatsPerMinute: text(r.bpm) } } } }),
};

/** One line in a case can stand for many: { "repeat": { "every_seconds": 60, "times": 1000 } }. */
function spread(reading) {
  if (!reading.repeat) return [reading];
  const { every_seconds, times } = reading.repeat;
  return Array.from({ length: times }, (_, i) => {
    const copy = { ...reading, repeat: undefined };
    for (const key of ['at', 'from', 'to']) if (reading[key]) copy[key] = localText(localMs(reading[key]) + i * every_seconds * 1000);
    return copy;
  });
}

export function toGooglePoints(readings) {
  return readings.flatMap(spread).map((r) => {
    const make = SHAPES[r.type];
    if (!make) throw new Error('Unknown kind of reading in a case: ' + r.type);
    const source = typeof r.source === 'string' ? SOURCES[r.source] : r.source;
    if (!source) throw new Error('Unknown source in a case: ' + r.source);
    const { dataType, sortAt, body } = make(r, r.times || 'full');
    return { dataType, localKey: sortAt.replace(' ', 'T').padEnd(19, sortAt.length === 10 ? 'T00:00:00' : ':00'), point: { dataSource: source, ...body } };
  });
}
