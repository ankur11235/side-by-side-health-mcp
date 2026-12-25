// connector.mjs: asks a copy of the connector a question the way Claude would,
// with a pretend Google behind it. Nothing here can reach the internet: any
// address other than the pretend Google is refused.

import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { instant, toGooglePoints } from './readings.mjs';

const LIMIT = 5000; // the connector's own notes say Google stops here without saying more exists

// Which local time Google filters each kind of data by.
const FILTER_FIELD = {
  steps: 'steps.interval.civil_start_time',
  distance: 'distance.interval.civil_start_time',
  'active-energy-burned': 'active_energy_burned.interval.civil_start_time',
  'daily-resting-heart-rate': 'daily_resting_heart_rate.date',
  'heart-rate': 'heart_rate.sample_time.civil_time',
  'daily-heart-rate-variability': 'daily_heart_rate_variability.date',
  'heart-rate-variability': 'heart_rate_variability.sample_time.civil_time',
  sleep: 'sleep.interval.civil_end_time',
  exercise: 'exercise.interval.civil_start_time',
};

function pretendGoogle(readings) {
  const all = toGooglePoints(readings);
  return async (input, init = {}) => {
    const url = new URL(String(input));
    if (url.origin !== 'https://health.googleapis.com' || (init.method ?? 'GET') !== 'GET') throw new Error('The evals blocked a request to ' + url.origin);
    const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    const dataType = url.pathname.match(/^\/v4\/users\/me\/dataTypes\/([^/]+)\/dataPoints$/)?.[1];
    const m = (url.searchParams.get('filter') || '').match(/^(\S+) >= "([^"]+)" AND (\S+) < "([^"]+)"$/);
    if (!dataType || !m || m[1] !== FILTER_FIELD[dataType] || m[3] !== m[1]) return answer({ error: { message: 'Bad request' } }, 400);
    const full = (bound) => (bound.length === 10 ? bound + 'T00:00:00' : bound);
    const matching = all
      .filter((p) => p.dataType === dataType && p.localKey >= full(m[2]) && p.localKey < full(m[4]))
      .sort((a, b) => b.localKey.localeCompare(a.localKey)); // newest first
    const size = Math.min(Number(url.searchParams.get('pageSize')) || 100, LIMIT);
    const from = Number(url.searchParams.get('pageToken') || 0);
    const paged = dataType === 'sleep' || dataType === 'exercise';
    const more = paged && from + size < matching.length;
    return answer({ dataPoints: matching.slice(from, from + size).map((p) => p.point), ...(more ? { nextPageToken: String(from + size) } : {}) });
  };
}

/** Load one copy of the connector and return a function that puts one case to it. */
export async function loadConnector(folder) {
  const { handleMcp } = await import(pathToFileURL(resolve(folder, 'src/mcp.js')).href);
  return async function ask(testCase) {
    const real = { fetch: globalThis.fetch, now: Date.now };
    globalThis.fetch = pretendGoogle(testCase.readings || []);
    const fixed = Date.parse(instant(testCase.now));
    Date.now = () => fixed; // the case decides what time it is
    try {
      const { method = 'tools/call', tool, arguments: args = {} } = testCase.ask;
      const params = method === 'tools/call' ? { name: tool, arguments: args } : {};
      const request = new Request('https://evals.invalid/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      const response = await (await handleMcp(request, { TIMEZONE: 'Asia/Kolkata' }, 'made-up-token')).json();
      if (response.error) return { failed: response.error.message };
      if (method !== 'tools/call') return { answer: response.result };
      const text = response.result.content[0].text;
      return response.result.isError ? { failed: text } : { answer: JSON.parse(text) };
    } catch (error) {
      return { failed: String(error.message || error) };
    } finally {
      globalThis.fetch = real.fetch;
      Date.now = real.now;
    }
  };
}
