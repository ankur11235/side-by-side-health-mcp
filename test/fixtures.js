// Made-up readings shaped like Google Health API data points. No real person's data.

export const FITBIT = { platform: 'FITBIT', recordingMethod: 'PASSIVELY_MEASURED', device: { displayName: 'Charge 6', formFactor: 'FITNESS_BAND' } };
export const APPLE = { platform: 'HEALTH_KIT', device: { displayName: 'Apple Watch', formFactor: 'WATCH' }, application: { packageName: 'com.apple.health' } };

const civil = (date, hours = 0, minutes = 0) => {
  const [year, month, day] = date.split('-').map(Number);
  return { date: { year, month, day }, time: { hours, minutes } };
};
const dateOnly = (date) => civil(date).date;
const iso = (date, hours, minutes = 0) => `${date}T${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:00Z`;

export const stepsPoint = (source, date, hour, count, minutes = 1) => ({
  dataSource: source,
  steps: { count: String(count), interval: { startTime: iso(date, hour), endTime: iso(date, hour, minutes), civilStartTime: civil(date, hour), civilEndTime: civil(date, hour, minutes) } },
});
export const restingPoint = (source, date, bpm) => ({ dataSource: source, dailyRestingHeartRate: { date: dateOnly(date), beatsPerMinute: String(bpm) } });
export const nightlyHrv = (source, date, rmssd) => ({ dataSource: source, dailyHeartRateVariability: { date: dateOnly(date), averageHeartRateVariabilityMilliseconds: rmssd } });
export const hrvSample = (source, date, hour, fields) => ({ dataSource: source, heartRateVariability: { sampleTime: { physicalTime: iso(date, hour), civilTime: civil(date, hour) }, ...fields } });
export const hrPoint = (source, date, hour, bpm) => ({ dataSource: source, heartRate: { beatsPerMinute: String(bpm), sampleTime: { physicalTime: iso(date, hour), civilTime: civil(date, hour) } } });
export const sleepPoint = (source, wokeOn, minutesAsleep) => ({
  dataSource: source,
  sleep: {
    interval: { startTime: iso(wokeOn, 0), endTime: iso(wokeOn, 7), civilStartTime: civil(wokeOn, 0), civilEndTime: civil(wokeOn, 7) },
    summary: { minutesAsleep: String(minutesAsleep), minutesAwake: '30', stagesSummary: [{ type: 'DEEP', minutes: '60', count: '3' }] },
    metadata: { nap: false },
  },
});
export const workoutPoint = (source, date, hour) => ({
  dataSource: source,
  exercise: {
    displayName: 'Run', exerciseType: 'RUNNING', activeDuration: '1800s',
    interval: { startTime: iso(date, hour), endTime: iso(date, hour, 30), civilStartTime: civil(date, hour) },
    metricsSummary: { distanceMillimeters: 5000000, caloriesKcal: 320.4, averageHeartRateBeatsPerMinute: '150' },
  },
});
