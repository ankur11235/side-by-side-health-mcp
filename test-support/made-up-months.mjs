// Three made-up months from an invented person, and a pretend Google that serves
// them. Used by the tests and to print the sample page. No real person's data.
//
//   node test-support/made-up-months.mjs     prints the sample page

import { pathToFileURL } from 'node:url';
import { dayOf, daysBetween } from '../src/compare.js';
import { TOOLS, makeContext } from '../src/tools.js';
import { APPLE, FITBIT, restingPoint, sleepPoint } from '../test/fixtures.js';

export const START = '2026-09-25';
export const END = '2026-12-23';
export const NOW = Date.parse('2026-12-24T12:00:00Z');

/** The same "random" numbers every time, so the sample never changes by itself. */
function dice(seed) {
  let s = seed;
  return () => ((s = (s * 48271) % 2147483647) / 2147483647) * 2 - 1; // -1 to 1
}

const within = (date, a, b) => date >= a && date <= b;

export function madeUpMonths() {
  const roll = dice(2026);
  const sleep = [];
  const resting = [];
  const steps = [];
  daysBetween(START, END).forEach((date, i) => {
    const wobble = roll() + roll();
    const offCharger = within(date, '2026-10-12', '2026-10-17'); // tracker in a drawer
    if (!offCharger && !within(date, '2026-11-29', '2026-11-29')) {
      const short = within(date, '2026-11-10', '2026-11-13');
      sleep.push(sleepPoint(FITBIT, date, Math.round((short ? 225 : 412) + wobble * 22)));
      const raised = within(date, '2026-12-02', '2026-12-05');
      resting.push(restingPoint(FITBIT, date, Math.round(60 + i * 0.055 + (raised ? 11 : 0) + roll() * 1.3)));
    }
    if (i % 4 === 1) resting.push(restingPoint(APPLE, date, Math.round(63 + roll() * 2)));
    if (i === 30 || i === 31) sleep.push(sleepPoint(APPLE, date, 430));
    const [year, month, day] = date.split('-').map(Number);
    const quiet = within(date, '2026-12-02', '2026-12-04');
    const count = quiet ? 1100 + i * 3 : Math.round(8200 * Math.exp((roll() + roll()) * 0.28));
    if (!offCharger) steps.push({ civilStartTime: { date: { year, month, day } }, steps: { countSum: String(count) } });
  });
  return { sleep, 'daily-resting-heart-rate': resting, steps };
}

/** Answers like Google: newest first, sleep 25 to a page, step totals only by POST. Records every question. */
export function pretendGoogle(data, { fail = [] } = {}) {
  const asked = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.origin !== 'https://health.googleapis.com') throw new Error('unexpected request to ' + url.origin);
    const [type, method] = url.pathname.replace('/v4/users/me/dataTypes/', '').split('/dataPoints');
    asked.push({ type, http: init.method ?? 'GET', path: url.pathname, body: init.body && JSON.parse(init.body), filter: url.searchParams.get('filter') });
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (fail.includes(type)) return json({ error: { message: 'Backend error' } }, 400);
    if (method === ':dailyRollUp') return json({ rollupDataPoints: data[type] });
    const [, from] = url.searchParams.get('filter').match(/>= "([^"]+)"/);
    const [, to] = url.searchParams.get('filter').match(/< "([^"]+)"/);
    const day = (p) => (type === 'sleep' ? dayOf('sleep', p.sleep) : dayOf('daily', p.dailyRestingHeartRate));
    const all = data[type].filter((p) => day(p) >= from && day(p) < to).sort((a, b) => day(b).localeCompare(day(a)));
    const size = type === 'sleep' ? 25 : 10000;
    const offset = Number(url.searchParams.get('pageToken') || 0);
    const next = offset + size;
    return json({ dataPoints: all.slice(offset, next), ...(next < all.length ? { nextPageToken: String(next) } : {}) });
  };
  return asked;
}

export const visit = (args = {}, now = NOW) =>
  TOOLS.find((t) => t.name === 'doctor_visit_page').run(args, makeContext({ TIMEZONE: 'UTC' }, 'g-access', now));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  pretendGoogle(madeUpMonths());
  process.stdout.write((await visit()).page);
}
