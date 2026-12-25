// summary.js — one page for a doctor's visit.
//
// Pure functions only, like compare.js: points in, one page of text out.
//
// It is written for someone with two minutes: at most three lines on top, a
// small table under them, and blank lines to fill in with a pen. It states what
// the devices recorded and never says why, names a condition or gives advice.
// Each number belongs to exactly one source. The blank lines are always blank:
// this code has no way to fill them in and never sees what is written there.

import { addDays, dayOf, daysBetween, describeSource } from './compare.js';

export const PAGE_MIN_DAYS = 30;
export const PAGE_MAX_DAYS = 90; // the longest range Google totals steps for in one question
export const STEPS_SOURCE = 'Fitbit or Google watch';

const LEAST_READINGS = 10; // fewer than this in the whole period: named, but not summarised
const LEAST_PER_PART = 7; // fewer than this in the first or last part: no direction given
const NEARBY_DAYS = 14; // an unusual day is judged against the two weeks either side of it
const MOST_OTHER_DAYS = 5; // below the main points, so the page stays one page

const minutesText = (m) => `${Math.floor(Math.round(m) / 60)}h ${String(Math.round(m) % 60).padStart(2, '0')}m`;
const stepsText = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+$)/g, ',');

// `smallest` is the smallest move worth naming between the first and last part.
// `spread` is the least day-to-day variation assumed, so that a very steady
// person does not get ordinary days called unusual. Steps are judged by ratio,
// because a quiet day and a long walk are not the same distance from normal.
const MEASURES = {
  sleep: { title: 'Sleep per night', word: 'sleep', show: minutesText, smallest: () => 20, spread: 20, scale: (v) => v },
  resting_heart_rate: { title: 'Resting heart rate', word: 'resting heart rate', show: (v) => `${Math.round(v)} bpm`, smallest: () => 2, spread: 1.5, scale: (v) => v },
  steps: { title: 'Steps per day', word: 'steps', show: stepsText, smallest: (usual) => usual * 0.1, spread: 0.25, scale: Math.log },
};

// ---- readings in: Map(source -> Map(date -> value)) ---------------------------

/** A measured number above zero, or null. An unset number can arrive as 0, and 0 here is never a real reading. */
const measured = (raw) => {
  const n = Number(raw);
  return raw !== null && raw !== undefined && Number.isFinite(n) && n > 0 ? n : null;
};

function put(sources, label, date, value) {
  if (!sources.has(label)) sources.set(label, new Map());
  sources.get(label).set(date, value);
}

/** Time asleep per source and wake-up day. Naps are left out and copies are not counted twice. */
export function sleepByNight(points, start, end, timeZone) {
  const sessions = new Map(); // source -> Map(date -> [{ from, to, minutes }])
  const notes = new Set();
  let naps = 0;
  for (const point of points) {
    const body = point.sleep;
    const date = body && dayOf('sleep', body, timeZone);
    if (!date || date < start || date > end) continue;
    const src = describeSource(point.dataSource);
    if (src.echo) { notes.add(copyNote(src.label)); continue; }
    if (body.metadata?.nap === true) { naps += 1; continue; }
    const minutes = measured(body.summary?.minutesAsleep);
    if (minutes === null) continue;
    if (!sessions.has(src.label)) sessions.set(src.label, new Map());
    const days = sessions.get(src.label);
    if (!days.has(date)) days.set(date, []);
    days.get(date).push({ from: Date.parse(body.interval?.startTime), to: Date.parse(body.interval?.endTime), minutes });
  }
  const sources = new Map();
  for (const [label, days] of sessions) {
    for (const [date, list] of days) {
      // A night broken in two is added up. Two records of the same hours are not: the longer one is kept.
      const kept = [];
      for (const s of list.sort((a, b) => b.minutes - a.minutes)) {
        if (kept.some((k) => s.from < k.to && k.from < s.to)) notes.add(`${label} held two records of the same hours of sleep on some nights. The longer one is used.`);
        else kept.push(s);
      }
      put(sources, label, date, kept.reduce((sum, s) => sum + s.minutes, 0));
    }
  }
  if (naps) notes.add(`${naps} nap${naps === 1 ? ' was' : 's were'} not counted in the sleep figures.`);
  return { sources, notes: [...notes] };
}

export function restingByDay(points, start, end) {
  const sources = new Map();
  const notes = new Set();
  for (const point of points) {
    const body = point.dailyRestingHeartRate;
    const date = body && dayOf('daily', body);
    const bpm = body && measured(body.beatsPerMinute);
    if (!date || date < start || date > end || bpm === null) continue;
    const src = describeSource(point.dataSource);
    if (src.echo) notes.add(copyNote(src.label));
    else put(sources, src.label, date, bpm);
  }
  return { sources, notes: [...notes] };
}

/** Google's own daily step totals, already limited to Fitbit and Google watches (see google.js). */
export function stepsByDay(rollups, start, end) {
  const sources = new Map();
  for (const row of rollups) {
    const date = dayOf('interval', { interval: { civilStartTime: row.civilStartTime } });
    const count = measured(row.steps?.countSum);
    if (date && date >= start && date <= end && count !== null) put(sources, STEPS_SOURCE, date, count);
  }
  return { sources, notes: [] };
}

const copyNote = (label) => `${label} looked like Fitbit data copied into Apple Health and back, so it is left out.`;

// ---- plain statistics ----------------------------------------------------------

function median(values) {
  const v = [...values].sort((a, b) => a - b);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

function variance(values) {
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (values.length - 1);
}

/** Split the period into three parts, as equal as the number of days allows. */
export function threeParts(start, end) {
  const days = daysBetween(start, end);
  const cut = [0, Math.round(days.length / 3), Math.round((days.length * 2) / 3), days.length];
  return [0, 1, 2].map((i) => ({ start: days[cut[i]], end: days[cut[i + 1] - 1], days: cut[i + 1] - cut[i] }));
}

/** First part against last part: 1 higher, -1 lower, 0 no clear change, null too few readings to say. */
export function direction(measureName, first, last) {
  if (first.length < LEAST_PER_PART || last.length < LEAST_PER_PART) return null;
  const [a, b] = [median(first), median(last)];
  // Three standard errors: on steady made-up data this wrongly named a change in about 2 rows out of 100.
  const noise = 3 * Math.sqrt(variance(first) / first.length + variance(last) / last.length);
  return Math.abs(b - a) < Math.max(MEASURES[measureName].smallest(a), noise) ? 0 : Math.sign(b - a);
}

/** Days far from that source's own usual level at the time, with neighbouring days joined into one entry. */
export function unusualDays(days, measureName) {
  const m = MEASURES[measureName];
  const flagged = [];
  for (const [date, value] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
    const [from, to] = [addDays(date, -NEARBY_DAYS), addDays(date, NEARBY_DAYS)];
    const nearby = [...days].filter(([d]) => d >= from && d <= to).map(([, v]) => v);
    if (nearby.length < LEAST_READINGS) continue;
    const usual = median(nearby);
    const scaled = nearby.map(m.scale);
    const centre = median(scaled);
    const spread = Math.max(1.4826 * median(scaled.map((v) => Math.abs(v - centre))), m.spread);
    const distance = (m.scale(value) - centre) / spread;
    if (Math.abs(distance) < 3.5) continue;
    const side = Math.sign(distance);
    const run = flagged.at(-1);
    if (run && run.side === side && addDays(run.end, 1) === date) {
      run.end = date;
      run.values.push(value);
      run.usual.push(usual);
      run.weight += Math.abs(distance);
    } else flagged.push({ start: date, end: date, side, values: [value], usual: [usual], weight: Math.abs(distance) });
  }
  return flagged;
}

// ---- the page --------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayText = (d) => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
const spanText = (a, b) => (a === b ? dayText(a) : a.slice(0, 7) === b.slice(0, 7) ? `${Number(a.slice(8))}–${dayText(b)}` : `${dayText(a)} – ${dayText(b)}`);
const capital = (text) => text[0].toUpperCase() + text.slice(1);
const longDay = (d) => `${dayText(d)} ${d.slice(0, 4)}`;
/** Device names come from outside, so nothing in one may break the table or pose as formatting. */
const safe = (label) => label.replace(/[\r\n|<>*_`#[\]\\]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);

const BLANK = '.'.repeat(70); // dots, because Markdown turns a line of underscores into a rule

/**
 * series: { sleep, resting_heart_rate, steps }, each { sources, notes, incomplete } or { error }.
 * Returns the page as Markdown, plus what was left off it so that Claude can say so.
 */
export function visitPage(series, start, end) {
  const parts = threeParts(start, end);
  const total = daysBetween(start, end).length;
  const rows = [];
  const changed = [];
  const steady = [];
  const unusual = [];
  const thin = new Set(); // row numbers
  const unread = [];
  const leftOff = new Set();

  for (const [name, m] of Object.entries(MEASURES)) {
    const data = series[name];
    if (data.error) {
      unread.push(`${m.title} could not be read from Google this time.`);
      continue;
    }
    for (const note of data.notes) leftOff.add(note);
    if (data.incomplete) unread.push(`${m.title}: Google held more records than could be read, so some days may be missing.`);

    const before = rows.length;
    for (const label of [...data.sources.keys()].sort()) {
      const days = data.sources.get(label);
      const source = safe(label);
      if (days.size < LEAST_READINGS) {
        leftOff.add(`${m.title}, ${source}: readings on only ${days.size} of ${total} days, too few to summarise.`);
        continue;
      }
      const inPart = parts.map((p) => [...days].filter(([d]) => d >= p.start && d <= p.end).map(([, v]) => v));
      // How many days a figure rests on is shown only where that makes the figure weak.
      const cells = inPart.map((v, i) => {
        if (!v.length) return 'no readings';
        return m.show(median(v)) + (v.length < parts[i].days / 2 ? ` (only ${v.length} of ${parts[i].days} days)` : '');
      });
      const moved = direction(name, inPart[0], inPart[2]);
      const [first, last] = [inPart[0], inPart[2]].map((v) => (v.length ? median(v) : null));
      const change = moved === null ? 'Too few readings to say' : moved ? `${moved > 0 ? 'Higher' : 'Lower'} by ${m.show(Math.abs(last - first))}` : 'No clear change';
      rows.push(`| **${m.title}**, ${source} | ${cells.join(' | ')} | ${change} |`);
      // A figure resting on fewer than half the days stays in the table, with its count, and out of the main points.
      if ([0, 2].some((i) => inPart[i].length < parts[i].days / 2)) {
        thin.add(rows.length);
      } else if (moved) changed.push(`${m.word} ${moved > 0 ? 'higher' : 'lower'}, ${m.show(first)} to ${m.show(last)} (${source})`);
      else if (moved === 0) steady.push(`${m.word} (${source})`);
      for (const u of unusualDays(days, name)) {
        const [low, high] = [Math.min(...u.values), Math.max(...u.values)].map(m.show);
        const text = `${m.word} ${low === high ? low : `${low} to ${high}`} on ${spanText(u.start, u.end)}, usually ${m.show(median(u.usual))} (${source})`;
        unusual.push({ ...u, text, row: rows.length });
      }
    }
    if (rows.length === before) unread.push(`${m.title}: ${data.sources.size ? 'too few readings to summarise' : `no readings from ${name === 'steps' ? 'a ' + STEPS_SOURCE : 'any device'}`}.`);
  }

  // The two largest stand-outs go on top, from different rows, so one device cannot crowd out the rest.
  const top = [];
  for (const u of [...unusual].sort((a, b) => b.weight - a.weight)) {
    if (top.length < 2 && !thin.has(u.row) && !top.some((t) => t.row === u.row)) top.push(u);
  }
  const byDate = (a, b) => a.start.localeCompare(b.start);
  const rest = unusual.filter((u) => !top.includes(u)).sort((a, b) => b.weight - a.weight);
  const others = rest.slice(0, MOST_OTHER_DAYS).sort(byDate).map((u) => capital(u.text) + '.');
  if (rest.length > MOST_OTHER_DAYS) others.push(`And ${rest.length - MOST_OTHER_DAYS} smaller.`);

  const main = [];
  if (changed.length) main.push(`**Changed, first ${parts[0].days} days to last ${parts[2].days}:** ${changed.join('; ')}.`);
  if (top.length) main.push(`**Stood out:** ${top.sort(byDate).map((u) => u.text).join('; ')}.`);
  if (steady.length) main.push(`**No clear change:** ${steady.join(', ')}.`);

  const list = (items) => items.map((i) => '- ' + i).join('\n');
  const section = (title, items) => (items.length ? [`## ${title}`, list(items)] : []);
  const page = [
    '# Wearable summary for a doctor\'s visit',
    `${longDay(start)} to ${longDay(end)} (${total} days). Recorded by consumer wearables, not medical equipment.`,
    '## Main points',
    main.length ? list(main) : 'Not enough readings in this period to say.',
    '## Fill in by hand',
    ['Symptoms or reason for the visit', 'Medicines and doses', 'Questions to ask'].map((q) => `**${q}**\n\n${BLANK}\n\n${BLANK}`).join('\n\n'),
    ...(rows.length ? ['## Usual levels', [`| | ${parts.map((p) => spanText(p.start, p.end)).join(' | ')} | Change, first to last |`, '|---|---|---|---|---|', ...rows].join('\n')] : []),
    ...section('Other days that stood out', others),
    ...section('Not on this page', unread),
    '## How to read this',
    list([
      'Figures are the middle value (median) of the days with a reading. Days without one are left out, not counted as zero.',
      'Each row is one source. Rows are never combined, and two devices can differ because they measure differently.',
      '"No clear change" means small, or within day-to-day variation. "Stood out" means far from that device\'s own usual level in the two weeks either side; even steady readings produce one now and then.',
      `Sleep leaves out naps. Steps are Google's daily total for ${STEPS_SOURCE} only, and a low day can be a day it was worn less. Apple Health steps are left out, because phone and watch can count the same steps twice.`,
    ]),
  ].join('\n\n') + '\n';
  return { page, left_off_the_page: [...leftOff] };
}
