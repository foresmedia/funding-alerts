import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig } from '../src/config.js';
import { run, recordsLeft, postJson, DeliveryError } from '../src/run.js';
import { FundingDataError } from '../src/fundingdata.js';
import { fixture, mockFetch, usageOk, apiError, manyRows, SLACK_URL, DISCORD_URL } from './helpers.mjs';

const NOW = new Date('2026-12-08T07:23:00Z');
const quiet = () => {};
const noWait = async () => {};

async function withDir(fn) {
  const dir = await mkdtemp(join(tmpdir(), 'funding-alerts-'));
  try { return await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

function config(dir, env = {}, argv = []) {
  return readConfig({ FUNDINGDATA_API_KEY: 'test-key', FUNDING_STATE_PATH: join(dir, 'seen.json'), FUNDING_COUNTRY: 'DE', ...env }, argv);
}

const readState = async (dir) => JSON.parse(await readFile(join(dir, 'seen.json'), 'utf8'));
const companies = /Example Robotics|Placeholder Health|Demo/;

test('dry run reads live data, prints the messages, posts nothing, keeps the state file', () => withDir(async (dir) => {
  const statePath = join(dir, 'seen.json');
  await writeFile(statePath, '{"version":1,"lastRun":null,"seen":{},"keys":{}}\n');
  const f = mockFetch([['/v1/usage', usageOk], ['/v1/rounds', { body: fixture() }]]);
  const logs = [];
  const s = await run(config(dir, { SLACK_WEBHOOK_URL: SLACK_URL, FUNDING_SECTOR: 'Robotics', FUNDING_STAGE: 'Series A', FUNDING_MIN_AMOUNT_USD: '1000000' }, ['--dry-run']), { fetchImpl: f, now: NOW, log: (m) => logs.push(m) });

  assert.equal(f.calls.length, 2, 'usage + rounds, no POST');
  for (const c of f.calls) {
    assert.equal(c.init.headers['X-Api-Key'], 'test-key');
    assert.ok(!c.url.includes('test-key'), 'the key is never in a URL');
    assert.ok(!c.init.method || c.init.method === 'GET');
  }
  const q = new URL(f.calls[1].url).searchParams;
  assert.equal(q.get('geo'), 'DE');
  assert.equal(q.get('sector'), 'Robotics');
  assert.equal(q.get('stage'), 'Series A');
  assert.equal(q.get('minAmountUSD'), '1000000');
  assert.equal(q.get('dateFrom'), '2026-12-01');
  assert.equal(q.get('sort'), 'date_desc');
  assert.equal(q.get('limit'), '25');
  assert.equal(s.new, 3);
  assert.equal(s.posted, 0);
  assert.match(logs.join('\n'), /DRY RUN: 1 message with 3 rounds would go to slack/);
  assert.match(logs.join('\n'), /Example Robotics GmbH/);
  assert.equal(await readFile(statePath, 'utf8'), '{"version":1,"lastRun":null,"seen":{},"keys":{}}\n');
}));

test('public repository: a dry run logs counts and record ids, not the rounds, and says why', () => withDir(async (dir) => {
  const f = mockFetch([['/v1/usage', usageOk], ['/v1/rounds', { body: fixture() }]]);
  const logs = [];
  const s = await run(config(dir, { SLACK_WEBHOOK_URL: SLACK_URL, FUNDING_REPO_PUBLIC: 'true' }, ['--dry-run']), { fetchImpl: f, now: NOW, log: (m) => logs.push(m) });
  const text = logs.join('\n');
  assert.equal(s.new, 3);
  assert.doesNotMatch(text, companies);
  assert.doesNotMatch(text, /news\.example|Sample Ventures|11\.6M/);
  assert.match(text, /This repository is public, so its Actions log is public too/);
  assert.match(text, /Record ids: i900004, i900003, i900002/);
}));

test('public repository with FUNDING_OUTPUT=stdout: the log has ids only; the rounds are recorded', () => withDir(async (dir) => {
  const f = mockFetch([['/v1/usage', usageOk], ['/v1/rounds', { body: fixture() }]]);
  const logs = [];
  const s = await run(config(dir, { FUNDING_OUTPUT: 'stdout', FUNDING_REPO_PUBLIC: 'true' }), { fetchImpl: f, now: NOW, log: (m) => logs.push(m) });
  assert.doesNotMatch(logs.join('\n'), companies);
  assert.match(logs.join('\n'), /Record ids: i900004, i900003, i900002/);
  assert.equal(s.posted, 3);
  assert.equal(Object.keys((await readState(dir)).seen).length, 4);
}));

test('private repository with FUNDING_OUTPUT=stdout: the rounds are in the log, and no line starts a workflow command', () => withDir(async (dir) => {
  const fx = fixture();
  fx.rows[0].company = 'Evil\n::error::injected\n##[group]x';
  const f = mockFetch([['/v1/usage', usageOk], ['/v1/rounds', { body: fx }]]);
  const logs = [];
  await run(config(dir, { FUNDING_OUTPUT: 'stdout' }), { fetchImpl: f, now: NOW, log: (m) => logs.push(m) });
  const lines = logs.join('\n').split('\n');
  assert.ok(lines.some((l) => l.includes('Placeholder Health')));
  for (const l of lines) assert.ok(!/^\s*(::|##\[)/.test(l), l);
}));

test('a live run posts to Slack once with the first-run line; the next run posts only new rounds, without it', () => withDir(async (dir) => {
  const posts = [];
  const fx = fixture();
  const later = { ...fx, total: 5, rows: [{ ...fx.rows[1], id: 'i900005', companyId: 'next-co', company: 'Next Company', amountUSD: 4e6 }, ...fx.rows] };
  let body = fx;
  const routes = [['/v1/usage', usageOk], ['/v1/rounds', () => ({ body })], ['hooks.slack.com', (url, init) => { posts.push(JSON.parse(init.body)); return { body: 'ok' }; }]];
  const c = config(dir, { SLACK_WEBHOOK_URL: SLACK_URL });
  const s1 = await run(c, { fetchImpl: mockFetch(routes), now: NOW, log: quiet });
  assert.equal(s1.posted, 3);
  assert.equal(posts.length, 1);
  assert.match(posts[0].text, /3 new\nFirst run: rounds dated 2026-12-01 or later\./);
  const state = await readState(dir);
  assert.deepEqual(Object.keys(state.seen).sort(), ['i900001', 'i900002', 'i900003', 'i900004']);
  assert.equal(state.lastRun, NOW.toISOString());

  const s2 = await run(c, { fetchImpl: mockFetch(routes), now: new Date('2026-12-09T07:23:00Z'), log: quiet });
  assert.equal(s2.new, 0);
  assert.equal(posts.length, 1);

  body = later;
  const s3 = await run(c, { fetchImpl: mockFetch(routes), now: new Date('2026-12-10T07:23:00Z'), log: quiet });
  assert.equal(s3.posted, 1);
  assert.match(posts[1].text, /Next Company/);
  assert.doesNotMatch(posts[1].text, /First run/);
}));

test('FUNDING_MAX_POSTS caps a run; the rest are marked handled and named in the footer, in the singular for one', () => withDir(async (dir) => {
  const posts = [];
  const f = mockFetch([['/v1/usage', usageOk], ['/v1/rounds', { body: fixture() }], ['discord.com/api/webhooks', (u, init) => { posts.push(JSON.parse(init.body)); return { status: 204, body: '' }; }]]);
  const s = await run(config(dir, { DISCORD_WEBHOOK_URL: DISCORD_URL, FUNDING_MAX_POSTS: '2' }), { fetchImpl: f, now: NOW, log: quiet });
  assert.equal(s.posted, 2);
  assert.match(posts.at(-1).content, /1 more new round was not posted/);
  assert.equal(Object.keys((await readState(dir)).seen).length, 4);
}));

test('fewer records left than FUNDING_MAX_RECORDS: the limit shrinks, and the footer shows both numbers', () => withDir(async (dir) => {
  const f = mockFetch([['/v1/usage', { body: { plan: 'free', used: 998, remaining: 2, monthlyRecords: 1000 } }], ['/v1/rounds', { body: { ...fixture(), rows: fixture().rows.slice(0, 2) } }]]);
  const s = await run(config(dir, {}, ['--dry-run']), { fetchImpl: f, now: NOW, log: quiet });
  assert.equal(new URL(f.calls[1].url).searchParams.get('limit'), '2');
  assert.match(s.messages[0], /4 rounds match the filters since 2026-12-01; this run read the newest 2 \(FUNDING_MAX_RECORDS = 25; 2 records left this month\)\./);
}));

test('paging follows nextCursor up to FUNDING_MAX_RECORDS', () => withDir(async (dir) => {
  const fx = fixture();
  const page1 = { ...fx, total: 4, rows: fx.rows.slice(0, 2), nextCursor: 'abc' };
  const page2 = { ...fx, total: 4, rows: fx.rows.slice(2, 3), nextCursor: 'def' };
  const f = mockFetch([['/v1/usage', usageOk], ['/v1/rounds', (url) => ({ body: new URL(url).searchParams.get('cursor') === 'abc' ? page2 : page1 })]]);
  const s = await run(config(dir, { FUNDING_MAX_RECORDS: '3' }, ['--dry-run']), { fetchImpl: f, now: NOW, log: quiet });
  assert.equal(s.read, 3);
  assert.equal(f.calls.length, 3);
  assert.equal(new URL(f.calls[2].url).searchParams.get('limit'), '1');
}));

test('no records left (usage): a warning in the log, one notice in the channel per month, no rounds read', () => withDir(async (dir) => {
  const used = { body: { plan: 'free', used: 1000, remaining: 0, monthlyRecords: 1000, resetsAt: '2027-01-01T00:00:00Z' } };
  const posts = [];
  const routes = [['/v1/usage', used], ['discord.com/api/webhooks', (u, init) => { posts.push(JSON.parse(init.body)); return { status: 204 }; }]];
  const c = config(dir, { DISCORD_WEBHOOK_URL: DISCORD_URL });
  const logs = [];
  const s = await run(c, { fetchImpl: mockFetch(routes), now: NOW, log: (m) => logs.push(m) });
  assert.match(s.skipped, /no records left this month \(resets 2027-01-01\)/);
  assert.ok(logs.includes('::warning::FundingData: no records left on this API key this month; the quota resets on 2027-01-01. No rounds were read.'), logs.join('\n'));
  assert.equal(posts.length, 1);
  assert.equal(posts[0].content, 'No FundingData records left on this API key this month. New funding rounds are posted again after the quota resets on 2027-01-01.');
  assert.equal((await readState(dir)).quotaNotice, '2026-12');

  const f2 = mockFetch(routes);
  await run(c, { fetchImpl: f2, now: new Date('2026-12-09T07:23:00Z'), log: quiet });
  assert.equal(posts.length, 1, 'no second notice in the same month');
  assert.ok(!f2.calls.some((x) => x.url.includes('/v1/rounds')));

  await run(c, { fetchImpl: mockFetch(routes), now: new Date('2027-01-01T07:23:00Z'), log: quiet });
  assert.equal(posts.length, 2, 'a new month gets a new notice');
}));

test('no records left in a dry run: the notice is printed, not posted, and not recorded', () => withDir(async (dir) => {
  const f = mockFetch([['/v1/usage', { body: { plan: 'free', used: 1000, remaining: 0, monthlyRecords: 1000, resetsAt: '2027-01-01T00:00:00Z' } }]]);
  const logs = [];
  await run(config(dir, { SLACK_WEBHOOK_URL: SLACK_URL }, ['--dry-run']), { fetchImpl: f, now: NOW, log: (m) => logs.push(m) });
  assert.equal(f.posts().length, 0);
  assert.match(logs.join('\n'), /DRY RUN: this notice would go to slack once this month/);
  await assert.rejects(readFile(join(dir, 'seen.json')));
}));

test('402 in the live error shape: the same warning and notice, nothing else posted', () => withDir(async (dir) => {
  const posts = [];
  const f = mockFetch([
    ['/v1/usage', usageOk],
    ['/v1/rounds', { status: 402, body: { ...apiError('payment_required', 'Monthly record quota used up'), resetsAt: '2027-01-01T00:00:00Z' } }],
    ['hooks.slack.com', (u, init) => { posts.push(JSON.parse(init.body)); return { body: 'ok' }; }],
  ]);
  const logs = [];
  const s = await run(config(dir, { SLACK_WEBHOOK_URL: SLACK_URL }), { fetchImpl: f, now: NOW, log: (m) => logs.push(m) });
  assert.match(s.skipped, /no records left/);
  assert.ok(logs.some((l) => l.startsWith('::warning::FundingData: no records left')));
  assert.equal(posts.length, 1);
  assert.match(posts[0].text, /^No FundingData records left/);
  const state = await readState(dir);
  assert.equal(state.quotaNotice, '2026-12');
  assert.deepEqual(state.seen, {});
}));

test('400 in the live error shape names the parameter and the allowed values', () => withDir(async (dir) => {
  const body = { ...apiError('invalid_parameter', 'Unknown sector', { param: 'sector', allowed: ['AI', 'Fintech'] }), didYouMean: ['AI'] };
  const f = mockFetch([['/v1/usage', usageOk], ['/v1/rounds', { status: 400, body }]]);
  await assert.rejects(run(config(dir, { FUNDING_SECTOR: 'Artificial Intelligence' }, ['--dry-run']), { fetchImpl: f, now: NOW, log: quiet }), (e) => {
    assert.ok(e instanceof FundingDataError);
    assert.match(e.message, /400 invalid_parameter: Unknown sector; parameter sector; allowed: AI, Fintech; did you mean: AI/);
    return true;
  });
}));

test('429 rate_limited from FundingData is retried once after Retry-After', () => withDir(async (dir) => {
  let n = 0;
  const waits = [];
  const f = mockFetch([['/v1/usage', usageOk], ['/v1/rounds', () => (n++ === 0 ? { status: 429, headers: { 'Retry-After': '2' }, body: apiError('rate_limited', 'Slow down') } : { body: fixture() })]]);
  const s = await run(config(dir, {}, ['--dry-run']), { fetchImpl: f, now: NOW, log: quiet, sleep: async (ms) => { waits.push(ms); } });
  assert.deepEqual(waits, [2000]);
  assert.equal(s.read, 4);
}));

test('a webhook answering 429 or 5xx is tried again, after Retry-After or Discord retry_after', () => withDir(async (dir) => {
  const run1 = async (env, answers) => {
    const waits = [];
    let n = 0;
    const f = mockFetch([['/v1/usage', usageOk], ['/v1/rounds', { body: fixture() }], [env.SLACK_WEBHOOK_URL ? 'hooks.slack.com' : 'discord.com/api/webhooks', () => answers[Math.min(n++, answers.length - 1)]]]);
    const s = await run(config(dir, env), { fetchImpl: f, now: NOW, log: quiet, sleep: async (ms) => { waits.push(ms); } });
    await rm(join(dir, 'seen.json'), { force: true });
    return { s, waits, posts: f.posts().length };
  };
  const slack = await run1({ SLACK_WEBHOOK_URL: SLACK_URL }, [{ status: 429, headers: { 'Retry-After': '3' }, body: 'rate_limited' }, { body: 'ok' }]);
  assert.deepEqual(slack.waits, [3000]);
  assert.equal(slack.posts, 2);
  assert.equal(slack.s.posted, 3);
  const discord = await run1({ DISCORD_WEBHOOK_URL: DISCORD_URL }, [{ status: 429, body: { message: 'You are being rate limited.', retry_after: 1.5 } }, { status: 204 }]);
  assert.deepEqual(discord.waits, [2000]);
  const server = await run1({ SLACK_WEBHOOK_URL: SLACK_URL }, [{ status: 503, body: 'unavailable' }, { status: 500, body: 'error' }, { body: 'ok' }]);
  assert.deepEqual(server.waits, [5000, 10000]);
  assert.equal(server.posts, 3);
}));

test('a webhook answering 404 is not retried; the run fails and the state file is not written', () => withDir(async (dir) => {
  const f = mockFetch([['/v1/usage', usageOk], ['/v1/rounds', { body: fixture() }], ['hooks.slack.com', { status: 404, body: 'no_service' }]]);
  await assert.rejects(run(config(dir, { SLACK_WEBHOOK_URL: SLACK_URL }), { fetchImpl: f, now: NOW, log: quiet, sleep: noWait }), (e) => {
    assert.match(e.message, /^POST hooks\.slack\.com answered 404: no_service$/);
    assert.ok(!e.message.includes('testtoken'), 'the webhook URL is not in the error');
    return true;
  });
  assert.equal(f.posts().length, 1);
  await assert.rejects(readFile(join(dir, 'seen.json')));
}));

test('a post split into messages: each delivered message is recorded at once, so a later failure repeats nothing', () => withDir(async (dir) => {
  const rows = manyRows(40, fixture().rows[0]);
  let n = 0;
  const f = mockFetch([
    ['/v1/usage', usageOk],
    ['/v1/rounds', { body: { as_of: '2026-12-08T08:00:00Z', total: 40, nextCursor: null, rows } }],
    ['discord.com/api/webhooks', () => (n++ === 0 ? { status: 204 } : { status: 400, body: { message: 'Invalid Form Body' } })],
  ]);
  await assert.rejects(run(config(dir, { DISCORD_WEBHOOK_URL: DISCORD_URL, FUNDING_MAX_POSTS: '40', FUNDING_MAX_RECORDS: '40' }), { fetchImpl: f, now: NOW, log: quiet, sleep: noWait }), /answered 400/);
  const first = JSON.parse(f.posts()[0].init.body).content;
  const inFirst = rows.filter((r) => first.includes(`Company ${r.id.slice(2).replace(/^0+(?=\d)/, '')} `)).map((r) => r.id);
  assert.ok(inFirst.length > 0 && inFirst.length < 40, `${inFirst.length} rows in the first message`);
  const state = await readState(dir);
  assert.deepEqual(Object.keys(state.seen).sort(), inFirst.sort());
  assert.equal(state.lastRun, NOW.toISOString(), 'a message was delivered, so the next run is not a first run');

  // The next run posts the rest, without the "First run" line.
  const g = mockFetch([
    ['/v1/usage', usageOk],
    ['/v1/rounds', { body: { as_of: '2026-12-09T08:00:00Z', total: 40, nextCursor: null, rows } }],
    ['discord.com/api/webhooks', { status: 204 }],
  ]);
  const s = await run(config(dir, { DISCORD_WEBHOOK_URL: DISCORD_URL, FUNDING_MAX_POSTS: '40', FUNDING_MAX_RECORDS: '40' }), { fetchImpl: g, now: new Date('2026-12-09T07:23:00Z'), log: quiet, sleep: noWait });
  assert.equal(s.firstRun, false);
  assert.equal(s.posted, 40 - inFirst.length);
  for (const p of g.posts()) assert.ok(!JSON.parse(p.init.body).content.includes('First run'));
}));

test('issue output opens one issue in the repository with the workflow token', () => withDir(async (dir) => {
  const f = mockFetch([['/v1/usage', usageOk], ['/v1/rounds', { body: fixture() }], ['api.github.com/repos/acme/alerts/issues', { status: 201, body: { number: 1 } }]]);
  const s = await run(config(dir, { FUNDING_OUTPUT: 'issue', GITHUB_TOKEN: 'gh-test', GITHUB_REPOSITORY: 'acme/alerts', FUNDING_ISSUE_LABEL: 'funding' }), { fetchImpl: f, now: NOW, log: quiet });
  assert.equal(s.posted, 3);
  const post = f.posts()[0];
  assert.equal(post.init.headers.Authorization, 'Bearer gh-test');
  const body = JSON.parse(post.init.body);
  assert.equal(body.title, 'Funding rounds 2026-12-08: 3 new (DE)');
  assert.deepEqual(body.labels, ['funding']);
}));

test('records left: the month plus prepaid credits, capped by the key budget', () => {
  assert.equal(recordsLeft(null), null);
  assert.equal(recordsLeft({ remaining: null }), null, 'unlimited plan');
  assert.equal(recordsLeft({ remaining: 0, credits: 40 }), 40, 'credits are spent after the month');
  assert.equal(recordsLeft({ remaining: 5, credits: 40 }), 45);
  assert.equal(recordsLeft({ remaining: 500, keyBudget: { records: 100, used: 97, remaining: 3 } }), 3);
  assert.equal(recordsLeft({ remaining: null, keyBudget: { remaining: 7 } }), 7);
  assert.equal(recordsLeft({ remaining: -2, credits: 0 }), 0);
});

test('no month left but prepaid credits: the run reads; a spent key budget stops it', () => withDir(async (dir) => {
  const f = mockFetch([['/v1/usage', { body: { plan: 'free', used: 1000, remaining: 0, credits: 10, monthlyRecords: 1000, resetsAt: '2027-01-01T00:00:00Z' } }], ['/v1/rounds', { body: fixture() }]]);
  const s = await run(config(dir, {}, ['--dry-run']), { fetchImpl: f, now: NOW, log: quiet });
  assert.equal(s.skipped, null);
  assert.equal(new URL(f.calls[1].url).searchParams.get('limit'), '10');

  const g = mockFetch([['/v1/usage', { body: { plan: 'pro', used: 10, remaining: 4990, monthlyRecords: 5000, keyBudget: { records: 50, used: 50, remaining: 0 }, resetsAt: '2027-01-01T00:00:00Z' } }]]);
  const t = await run(config(dir, {}, ['--dry-run']), { fetchImpl: g, now: NOW, log: quiet });
  assert.match(t.skipped, /no records left this month \(resets 2027-01-01\)/);
  assert.equal(g.calls.length, 1, 'no rounds read');
}));

test('402 without resetsAt (the live body has retryAfter only): the reset date comes from /v1/usage', () => withDir(async (dir) => {
  const f = mockFetch([
    ['/v1/usage', usageOk],
    ['/v1/rounds', { status: 402, body: { ...apiError('payment_required', 'Monthly record quota used up'), reason: 'monthly_quota', retryAfter: 2000000 } }],
  ]);
  const s = await run(config(dir, {}, ['--dry-run']), { fetchImpl: f, now: NOW, log: quiet });
  assert.equal(s.skipped, 'no records left this month (resets 2027-01-01)');
}));

test('a webhook that cannot be reached is tried again; after three attempts one line without the URL', () => withDir(async (dir) => {
  const reset = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) });
  let n = 0;
  const waits = [];
  const logs = [];
  const f = mockFetch([['/v1/usage', usageOk], ['/v1/rounds', { body: fixture() }]]);
  const flaky = async (url, init) => {
    if (String(url).includes('hooks.slack.com')) {
      f.calls.push({ url: String(url), init });
      if (n++ < 2) throw reset();
      return new Response('ok');
    }
    return f(url, init);
  };
  const s = await run(config(dir, { SLACK_WEBHOOK_URL: SLACK_URL }), { fetchImpl: flaky, now: NOW, log: (m) => logs.push(m), sleep: async (ms) => { waits.push(ms); } });
  assert.equal(s.posted, 3);
  assert.deepEqual(waits, [5000, 10000]);
  assert.ok(logs.some((l) => l === 'POST hooks.slack.com failed: fetch failed (ECONNRESET); waiting 5s before attempt 2 of 3'), logs.join('\n'));
  assert.ok(f.posts()[0].init.signal, 'each POST has a timeout');

  await rm(join(dir, 'seen.json'), { force: true });
  const down = async (url, init) => (String(url).includes('hooks.slack.com') ? Promise.reject(reset()) : f(url, init));
  await assert.rejects(run(config(dir, { SLACK_WEBHOOK_URL: SLACK_URL }), { fetchImpl: down, now: NOW, log: quiet, sleep: noWait }), (e) => {
    assert.ok(e instanceof DeliveryError);
    assert.equal(e.message, 'POST hooks.slack.com failed: fetch failed (ECONNRESET)');
    assert.ok(!e.message.includes(SLACK_URL));
    return true;
  });
}));

test('a network error message that contains the webhook URL never prints it', async () => {
  const leak = async (url) => { throw new TypeError(`Failed to parse URL from ${url}`); };
  await assert.rejects(postJson(leak, SLACK_URL, {}, { sleep: noWait }), (e) => {
    assert.ok(!e.message.includes(SLACK_URL), e.message);
    assert.match(e.message, /Failed to parse URL from the webhook URL/);
    return true;
  });
});
