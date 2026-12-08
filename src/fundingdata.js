// Minimal FundingData REST client: /v1/usage (not metered) and /v1/rounds (metered per record returned).
// The key goes in the X-Api-Key header, never in the URL.

import { logText } from './text.js';

// Error bodies: { error: { code, message, param, allowed, docs, requestId }, allowed, didYouMean, … }
// since API 1.7.0; before that, error was a string with message, allowed and didYouMean beside it.
// The message is for the Actions log: logText keeps it on one line and leaves its links intact.
export class FundingDataError extends Error {
  constructor(status, body, path) {
    const obj = body && typeof body === 'object' ? body : {};
    const e = obj.error && typeof obj.error === 'object' ? obj.error : { code: obj.error, message: obj.message };
    const code = e.code ? logText(e.code, 60) : undefined;
    const allowed = e.allowed ?? obj.allowed;
    const didYouMean = e.didYouMean ?? obj.didYouMean;
    const detail = typeof body === 'string'
      ? logText(body, 300)
      : [
          e.message && logText(e.message),
          e.param && `parameter ${logText(e.param, 60)}`,
          allowed && `allowed: ${logText([].concat(allowed).join(', '), 500)}`,
          didYouMean && `did you mean: ${logText([].concat(didYouMean).join(', '), 100)}`,
          e.requestId && `request ${logText(e.requestId, 60)}`,
        ].filter(Boolean).join('; ');
    super(`FundingData ${path} answered ${status}${code ? ` ${code}` : ''}${detail ? `: ${detail}` : ''}`);
    this.status = status;
    this.code = code;
    this.body = body;
    this.resetsAt = e.resetsAt ?? obj.resetsAt ?? obj.info?.resetsAt ?? null;
  }
}

// A short note on what to do, printed after the error.
export function errorHint(err) {
  if (err.status === 429) {
    return /^daily/.test(err.code || '')
      ? 'the daily request limit of this FundingData account is reached; it resets at 00:00 UTC and the next run after that continues'
      : 'too many requests in a short time; the next run continues';
  }
  return {
    400: 'a filter value is not in the vocabulary; see https://fundingdata.com/v1/facets',
    401: 'check the FUNDINGDATA_API_KEY secret',
    402: 'the monthly records are used up; the next run after the reset continues',
    403: 'this filter or type needs a paid plan',
  }[err.status] || null;
}

const ROUND_FIELDS = 'company,companyId,date,stage,stageEstimate,stageEstimated,amountUSD,amountNative,currency,leadInvestors,geo,sector,citation,firstSeenAt';

export function createClient({ apiKey, baseUrl = 'https://fundingdata.com', fetchImpl = globalThis.fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = () => {} }) {
  async function get(path, params = {}) {
    const url = new URL(baseUrl + path);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(url.toString(), { headers: { 'X-Api-Key': apiKey, Accept: 'application/json', 'User-Agent': 'funding-alerts (github actions template)' } });
      const text = await res.text();
      let body;
      try { body = text ? JSON.parse(text) : null; } catch { body = text; }
      if (res.ok) return { body, headers: res.headers };
      const err = new FundingDataError(res.status, body, path);
      // Retry once: the burst limit (429 rate_limited) after Retry-After, and server errors (5xx).
      // A daily or monthly limit (429 daily_key_limit / daily_limit, 402) is not retried.
      const burst = res.status === 429 && !/^daily/.test(err.code || '');
      if (attempt === 0 && (burst || res.status >= 500)) {
        const wait = burst ? Math.min(Number(res.headers.get('retry-after')) || 30, 60) : 5;
        log(`FundingData answered ${res.status}${err.code ? ` ${err.code}` : ''}; waiting ${wait}s and trying once more`);
        await sleep(wait * 1000);
        continue;
      }
      throw err;
    }
  }

  return {
    async usage() {
      const { body } = await get('/v1/usage');
      return body;
    },
    // Newest rounds first for the filters, at most maxRecords rows, paging with nextCursor.
    async rounds(filters, { dateFrom, maxRecords }) {
      const rows = [];
      const warnings = [];
      let cursor;
      let total = null;
      let asOf = null;
      let quotaRemaining = null;
      while (rows.length < maxRecords) {
        const params = { ...filters, dateFrom, sort: 'date_desc', fields: ROUND_FIELDS, limit: Math.min(maxRecords - rows.length, 1000) };
        if (cursor) params.cursor = cursor;
        const { body, headers } = await get('/v1/rounds', params);
        if (total === null && typeof body.total === 'number') total = body.total;
        asOf = asOf || body.as_of || null;
        if (Array.isArray(body.warnings)) warnings.push(...body.warnings.map((w) => logText(typeof w === 'string' ? w : JSON.stringify(w))));
        const q = headers.get('x-quota-remaining');
        if (q !== null && q !== '') quotaRemaining = Number(q);
        rows.push(...(body.rows || []));
        cursor = body.nextCursor;
        if (!cursor || !(body.rows || []).length) break;
      }
      return { rows: rows.slice(0, maxRecords), total, asOf, warnings, quotaRemaining };
    },
  };
}
