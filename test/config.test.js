import test from 'node:test';
import assert from 'node:assert/strict';
import { readConfig, ConfigError, filterLabel } from '../src/config.js';
import { SLACK_URL, DISCORD_URL } from './helpers.mjs';

const base = { FUNDINGDATA_API_KEY: 'test-key' };

test('the API key is required', () => {
  assert.throws(() => readConfig({}, []), ConfigError);
});

test('filters map to API parameters', () => {
  const c = readConfig({ ...base, FUNDING_COUNTRY: 'uk', FUNDING_SECTOR: 'Fintech', FUNDING_STAGE: 'series a', FUNDING_MIN_AMOUNT_USD: '1,000,000' }, []);
  assert.deepEqual(c.filters, { geo: 'GB', sector: 'Fintech', stage: 'Series A', minAmountUSD: '1000000' });
  assert.equal(filterLabel(c.filters), 'GB · Fintech · Series A · ≥ $1.0M');
});

test('the minimum amount label uses K, M and B', () => {
  assert.equal(filterLabel(readConfig({ ...base, FUNDING_MIN_AMOUNT_USD: '500000' }, []).filters), '≥ $500K');
  assert.equal(filterLabel(readConfig({ ...base, FUNDING_MIN_AMOUNT_USD: '1500000000' }, []).filters), '≥ $1.5B');
  assert.equal(filterLabel(readConfig({ ...base, FUNDING_MIN_AMOUNT_USD: '25000' }, []).filters), '≥ $25K');
});

test('a region is accepted as the country filter', () => {
  assert.equal(readConfig({ ...base, FUNDING_COUNTRY: 'europe' }, []).filters.geo, 'Europe');
});

test('bad values are refused with the allowed values', () => {
  assert.throws(() => readConfig({ ...base, FUNDING_COUNTRY: 'Germany' }, []), /ISO-3166/);
  assert.throws(() => readConfig({ ...base, FUNDING_STAGE: 'Series Z' }, []), /Series A/);
  assert.throws(() => readConfig({ ...base, FUNDING_MIN_AMOUNT_USD: 'lots' }, []), /US dollars/);
  assert.throws(() => readConfig({ ...base, FUNDING_LOOKBACK_DAYS: '0' }, []), /1 to 60/);
  assert.throws(() => readConfig({ ...base, FUNDING_OUTPUT: 'email' }, []), /FUNDING_OUTPUT/);
});

test('auto output picks Slack, then Discord, then stdout; issues only when asked for', () => {
  assert.equal(readConfig({ ...base, SLACK_WEBHOOK_URL: SLACK_URL, DISCORD_WEBHOOK_URL: DISCORD_URL }, []).target, 'slack');
  assert.equal(readConfig({ ...base, DISCORD_WEBHOOK_URL: DISCORD_URL }, []).target, 'discord');
  assert.equal(readConfig({ ...base, GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r' }, []).target, 'stdout');
  assert.equal(readConfig({ ...base, GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', FUNDING_OUTPUT: 'issue' }, []).target, 'issue');
  assert.equal(readConfig({ ...base }, []).target, 'stdout');
});

test('an explicit output needs its secret, except in a dry run', () => {
  assert.throws(() => readConfig({ ...base, FUNDING_OUTPUT: 'slack' }, []), /SLACK_WEBHOOK_URL/);
  const c = readConfig({ ...base, FUNDING_OUTPUT: 'slack' }, ['--dry-run']);
  assert.equal(c.dryRun, true);
  assert.equal(c.target, 'slack');
  assert.equal(readConfig({ ...base, DRY_RUN: 'true' }, []).dryRun, true);
});

test('webhook URLs are checked before any request, and the value is never in the error', () => {
  const secretish = 'https://example.com/hooks/' + 'not-a-slack-hook-9f8e7d';
  for (const [name, value] of [['SLACK_WEBHOOK_URL', secretish], ['DISCORD_WEBHOOK_URL', secretish], ['SLACK_WEBHOOK_URL', 'http://hooks.slack.com/services/' + 'T0/B0/x'], ['DISCORD_WEBHOOK_URL', 'https://discord.com/api/webhooks/' + 'abc/def']]) {
    assert.throws(() => readConfig({ ...base, [name]: value }, []), (e) => {
      assert.ok(e instanceof ConfigError);
      assert.match(e.message, new RegExp(name));
      assert.ok(!e.message.includes(value) && !e.message.includes('9f8e7d'), e.message);
      return true;
    });
  }
  // Accepted shapes: Slack app and workflow webhooks; Discord with an API version, the old host, a thread.
  for (const v of ['https://hooks.slack.com/triggers/' + 'T0/123/abc', 'https://hooks.slack.com/workflows/' + 'T0/A0/1/abc']) assert.equal(readConfig({ ...base, SLACK_WEBHOOK_URL: v }, []).target, 'slack');
  for (const v of ['https://discord.com/api/v10/webhooks/' + '1/abc', 'https://discordapp.com/api/webhooks/' + '1/abc', 'https://discord.com/api/webhooks/' + '1/abc?thread_id=2']) assert.equal(readConfig({ ...base, DISCORD_WEBHOOK_URL: v }, []).target, 'discord');
});

test('a live run in GitHub Actions with auto output and no webhook fails before reading records', () => {
  const actions = { ...base, GITHUB_ACTIONS: 'true' };
  // Scheduled, and started by hand with dry run unticked (the reviewer's case: rows marked handled, no word).
  for (const event of ['schedule', 'workflow_dispatch']) {
    assert.throws(() => readConfig({ ...actions, GITHUB_EVENT_NAME: event }, []), /this run has nowhere to post/, event);
  }
  // Allowed: a dry run, an explicit stdout, a webhook, a run outside GitHub Actions.
  assert.equal(readConfig({ ...actions, GITHUB_EVENT_NAME: 'workflow_dispatch', DRY_RUN: 'true' }, []).target, 'stdout');
  assert.equal(readConfig({ ...actions, FUNDING_OUTPUT: 'stdout' }, []).target, 'stdout');
  assert.equal(readConfig({ ...actions, SLACK_WEBHOOK_URL: SLACK_URL }, []).target, 'slack');
  assert.equal(readConfig(base, []).target, 'stdout');
});

test('the workflow tells the run whether the repository is public; in Actions without it, public', () => {
  assert.equal(readConfig({ ...base, FUNDING_REPO_PUBLIC: 'true' }, []).repoPublic, true);
  assert.equal(readConfig({ ...base, FUNDING_REPO_PUBLIC: 'false' }, []).repoPublic, false);
  assert.equal(readConfig({ ...base, FUNDING_REPO_PUBLIC: 'false', GITHUB_ACTIONS: 'true', FUNDING_OUTPUT: 'stdout' }, []).repoPublic, false);
  assert.equal(readConfig({ ...base, GITHUB_ACTIONS: 'true', FUNDING_OUTPUT: 'stdout' }, []).repoPublic, true);
  assert.equal(readConfig(base, []).repoPublic, false); // a local run
});

test('defaults stay inside a Free key (25 records a run)', () => {
  const c = readConfig(base, []);
  assert.equal(c.maxRecords, 25);
  assert.equal(c.lookbackDays, 7);
  assert.ok(c.maxRecords * 31 <= 1000);
});
