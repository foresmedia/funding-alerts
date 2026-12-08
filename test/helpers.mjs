// Shared test helpers. Not a test file: package.json runs test/*.test.js only.
import { readFileSync } from 'node:fs';

export const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/rounds.json', import.meta.url), 'utf8'));

// Webhook URLs in the shape the run accepts, written in parts so the secret check does not read
// them as real ones.
export const SLACK_URL = 'https://hooks.slack.com/services/' + 'T00000000/B00000000/' + 'testtoken';
export const DISCORD_URL = 'https://discord.com/api/webhooks/' + '123456/' + 'test-token';

export function mockFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    for (const [match, handler] of routes) {
      if (String(url).includes(match)) {
        const r = typeof handler === 'function' ? handler(String(url), init, calls) : handler;
        const status = r.status ?? 200;
        const body = status === 204 ? null : typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {});
        return new Response(body, { status, headers: r.headers ?? {} });
      }
    }
    return new Response('not found', { status: 404 });
  };
  fn.calls = calls;
  fn.posts = () => calls.filter((c) => c.init.method === 'POST');
  return fn;
}

export const usageOk = { body: { plan: 'free', used: 100, remaining: 900, monthlyRecords: 1000, resetsAt: '2027-01-01T00:00:00Z' } };

// Error bodies as the live API sends them (API 1.7.0 and later).
export const apiError = (code, message, extra = {}) => ({ error: { code, message, docs: 'https://fundingdata.com/docs/errors', requestId: 'req_test', ...extra } });

// Rows with long names, enough for a post to be split into several messages.
export function manyRows(n, base) {
  return Array.from({ length: n }, (_, i) => ({ ...base, id: `i8${String(i).padStart(5, '0')}`, companyId: `c${i}`, company: `Company ${i} ${'x'.repeat(60)}`, amountUSD: 1e6 + i }));
}
