import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient, FundingDataError, errorHint } from '../src/fundingdata.js';
import { mockFetch, apiError } from './helpers.mjs';

const client = (f, waits = []) => createClient({ apiKey: 'test-key', fetchImpl: f, sleep: async (ms) => { waits.push(ms); } });

test('errors in the live shape: code, message, parameter, allowed values and request id', async () => {
  const body = { ...apiError('invalid_parameter', 'Unknown sector', { param: 'sector', allowed: ['AI', 'Fintech'] }), didYouMean: ['AI'] };
  const f = mockFetch([['/v1/rounds', { status: 400, body }]]);
  await assert.rejects(client(f).rounds({ sector: 'Artificial Intelligence' }, { dateFrom: '2026-12-01', maxRecords: 25 }), (e) => {
    assert.ok(e instanceof FundingDataError);
    assert.equal(e.status, 400);
    assert.equal(e.code, 'invalid_parameter');
    assert.equal(e.message, 'FundingData /v1/rounds answered 400 invalid_parameter: Unknown sector; parameter sector; allowed: AI, Fintech; did you mean: AI; request req_test');
    return true;
  });
});

test('errors in the older shape (error as a string) still read', () => {
  const e = new FundingDataError(400, { error: 'bad_sector', message: 'Unknown sector', allowed: ['AI'], didYouMean: 'AI' }, '/v1/rounds');
  assert.equal(e.code, 'bad_sector');
  assert.match(e.message, /answered 400 bad_sector: Unknown sector; allowed: AI; did you mean: AI$/);
});

test('error text from the API is one line', () => {
  const e = new FundingDataError(500, apiError('internal', 'line one\r\n::error::line two'), '/v1/rounds');
  assert.ok(!/[\r\n]/.test(e.message), e.message);
  const plain = new FundingDataError(502, 'Bad gateway\n<html>', '/v1/usage');
  assert.ok(!/[\r\n]/.test(plain.message), plain.message);
});

test('402 carries the reset time when the API gives one', () => {
  const e = new FundingDataError(402, { ...apiError('payment_required', 'Monthly records used up'), resetsAt: '2027-01-01T00:00:00Z' }, '/v1/rounds');
  assert.equal(e.resetsAt, '2027-01-01T00:00:00Z');
});

test('a 5xx is tried once more after 5 s; a second 5xx fails', async () => {
  let n = 0;
  const waits = [];
  const ok = mockFetch([['/v1/usage', () => (n++ === 0 ? { status: 503, body: apiError('upstream_error', 'try again') } : { body: { plan: 'free', remaining: 5 } })]]);
  assert.equal((await client(ok, waits).usage()).remaining, 5);
  assert.deepEqual(waits, [5000]);
  const bad = mockFetch([['/v1/usage', { status: 502, body: apiError('upstream_error', 'try again') }]]);
  await assert.rejects(client(bad).usage(), (e) => e.status === 502);
  assert.equal(bad.calls.length, 2);
});

test('429 daily_key_limit is not retried, and the hint says when it resets', async () => {
  const f = mockFetch([['/v1/rounds', { status: 429, headers: { 'Retry-After': '3600' }, body: apiError('daily_key_limit', 'Daily request limit reached') }]]);
  const waits = [];
  await assert.rejects(client(f, waits).rounds({}, { dateFrom: '2026-12-01', maxRecords: 25 }), (e) => {
    assert.equal(e.code, 'daily_key_limit');
    assert.match(errorHint(e), /daily request limit .* resets at 00:00 UTC/);
    return true;
  });
  assert.equal(f.calls.length, 1);
  assert.deepEqual(waits, []);
});

test('hints for the other errors', () => {
  const hint = (status, code) => errorHint(new FundingDataError(status, apiError(code, 'x'), '/v1/rounds'));
  assert.match(hint(401, 'unauthorized'), /FUNDINGDATA_API_KEY/);
  assert.match(hint(402, 'payment_required'), /monthly records/);
  assert.match(hint(403, 'forbidden'), /paid plan/);
  assert.match(hint(400, 'invalid_parameter'), /v1\/facets/);
  assert.match(hint(429, 'rate_limited'), /short time/);
  assert.equal(hint(418, 'teapot'), null);
});

test('links in API error text stay intact in the log (no zero-width spaces), on one line', () => {
  const url = 'https://fundingdata.com/console#/keys';
  const e = new FundingDataError(401, apiError('invalid_credentials', `The API key was not accepted. Keys: ${url}\n::error::x`), '/v1/usage');
  assert.ok(e.message.includes(url), e.message);
  assert.ok(!/[\u200b-\u200d\r\n]/.test(e.message), e.message);
  const w = new FundingDataError(400, `See https://fundingdata.com/docs/errors`, '/v1/rounds');
  assert.ok(w.message.endsWith('See https://fundingdata.com/docs/errors'), w.message);
});
