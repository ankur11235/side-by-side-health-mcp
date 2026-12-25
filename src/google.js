// google.js — every call this server makes to Google lives in this one file,
// so it is easy to check that it only ever READS.

import { addDays } from './compare.js';

export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly',
  'https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly',
  'https://www.googleapis.com/auth/googlehealth.sleep.readonly',
];

export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const HEALTH_URL = 'https://health.googleapis.com/v4/users/me/dataTypes';

/** Google no longer accepts our stored permission: the person must connect again. */
export class ReconnectError extends Error {}

export class HealthApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function postForm(url, fields) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
  let body = {};
  try {
    body = await res.json();
  } catch {
    /* empty or non-JSON body */
  }
  return { ok: res.ok, status: res.status, body };
}

/** Swap the one-time code Google sends back after sign-in for tokens. */
export async function exchangeCode(env, code, redirectUri) {
  const { ok, body } = await postForm(TOKEN_URL, {
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
  });
  if (!ok) throw new Error('Google refused the sign-in code (' + (body.error || 'unknown') + ')');
  return body;
}

/** Ask Google which account just signed in. */
export async function fetchEmail(accessToken) {
  const res = await fetch(USERINFO_URL, { headers: { authorization: 'Bearer ' + accessToken } });
  if (!res.ok) throw new Error('Could not read the Google account email');
  const info = await res.json();
  return { email: String(info.email || '').toLowerCase(), verified: info.email_verified === true || info.email_verified === 'true' };
}

/** Tell Google to forget a permission (used when the wrong account signs in). */
export async function revokeToken(token) {
  try {
    await postForm(REVOKE_URL, { token });
  } catch {
    /* best effort */
  }
}

// Google access tokens last an hour. We keep the current one in memory only
// (never on disk) so that we do not ask Google for a new one on every question.
const accessCache = new Map();

export async function googleAccessToken(env, refreshToken, now = Date.now()) {
  const hit = accessCache.get(refreshToken);
  if (hit && hit.expires > now + 60_000) return hit.token;
  const { ok, body } = await postForm(TOKEN_URL, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: env.GOOGLE_CLIENT_ID,
    client_secret: env.GOOGLE_CLIENT_SECRET,
  });
  if (!ok) {
    if (body.error === 'invalid_grant') throw new ReconnectError('Google permission expired or was removed');
    throw new Error('Google token refresh failed (' + (body.error || 'unknown') + ')');
  }
  if (accessCache.size > 20) accessCache.clear();
  accessCache.set(refreshToken, { token: body.access_token, expires: now + (body.expires_in || 3600) * 1000 });
  return body.access_token;
}

export function clearAccessCache() {
  accessCache.clear();
}

/**
 * Read raw data points of one type. "Raw" matters: unlike Google's merged
 * ("reconciled") view, every raw point still says which device or app wrote it.
 * Returns { points, truncated } — truncated is true if we stopped at maxPages.
 */
export async function listDataPoints(googleToken, dataType, filter, { maxPages = 5 } = {}) {
  const pageSize = dataType === 'sleep' || dataType === 'exercise' ? 25 : 10000;
  const points = [];
  let pageToken = '';
  for (let page = 0; page < maxPages; page++) {
    const url = new URL(`${HEALTH_URL}/${dataType}/dataPoints`);
    url.searchParams.set('pageSize', String(pageSize));
    if (filter) url.searchParams.set('filter', filter);
    if (pageToken) url.searchParams.set('pageToken', pageToken);
    const body = await getJson(url, googleToken);
    points.push(...(body.dataPoints || []));
    pageToken = body.nextPageToken || '';
    if (!pageToken) return { points, truncated: false };
  }
  return { points, truncated: true };
}

/**
 * Google's own daily step totals for up to 90 days, one row per day.
 *
 * This is the one question sent as a POST, because Google takes its details in
 * the body. It still only reads: it runs on the same read-only permission.
 *
 * Google merges sources when it adds up a day, which this project never does.
 * So the question is always limited to Google's "google-wearables" family
 * (Fitbit trackers and Pixel Watch). Google offers no such family for Apple
 * Health, which is why Apple steps cannot be totalled this way.
 */
export async function dailyStepTotals(googleToken, start, endInclusive) {
  const date = (text) => {
    const [year, month, day] = text.split('-').map(Number);
    return { date: { year, month, day } };
  };
  const question = {
    range: { start: date(start), end: date(addDays(endInclusive, 1)) },
    windowSizeDays: 1,
    pageSize: 90,
    dataSourceFamily: 'users/me/dataSourceFamilies/google-wearables',
  };
  const url = new URL(`${HEALTH_URL}/steps/dataPoints:dailyRollUp`);
  const rows = [];
  let pageToken = '';
  for (let page = 0; page < 3; page++) {
    const body = await getJson(url, googleToken, pageToken ? { ...question, pageToken } : question);
    rows.push(...(body.rollupDataPoints || []));
    pageToken = body.nextPageToken || '';
    if (!pageToken) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

async function getJson(url, googleToken, question) {
  const headers = { authorization: 'Bearer ' + googleToken };
  const init = question ? { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(question) } : { headers };
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, init);
    if (res.ok) return res.json();
    if ((res.status === 429 || res.status >= 500) && attempt === 0) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      continue;
    }
    let message = 'Google Health API error';
    try {
      message = (await res.json()).error?.message || message;
    } catch {
      /* keep default */
    }
    throw new HealthApiError(res.status, `${message} (HTTP ${res.status})`);
  }
}
