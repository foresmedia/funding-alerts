// Checks on the workflow, package.json and README that the code itself cannot catch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { slackMessages } from '../src/format.js';
import { fixture } from './helpers.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const workflow = read('.github/workflows/funding-alerts.yml');
const readme = read('README.md');

test('workflow: checks out the branch, commits the state file after a failed run, pulls before pushing', () => {
  assert.match(workflow, /uses: actions\/checkout@v\d+\n\s+with:\n(?:\s+#.*\n)*\s+ref: \$\{\{ github\.ref_name \}\}/);
  const commit = workflow.slice(workflow.indexOf('- name: Commit the state file'));
  assert.match(commit, /if: \$\{\{ !cancelled\(\) \}\}/);
  assert.ok(commit.indexOf('git pull --rebase') > 0 && commit.indexOf('git pull --rebase') < commit.indexOf('git push'));
});

test('workflow: the run knows whether the repository is public; issues: write is explained', () => {
  assert.match(workflow, /FUNDING_REPO_PUBLIC: \$\{\{ steps\.repo\.outputs\.public \}\}/);
  assert.match(workflow, /EVENT_PRIVATE: \$\{\{ github\.event\.repository\.private \}\}/);
  assert.match(workflow, /issues: write\s+# needed only when FUNDING_OUTPUT is "issue"/);
});

test('package.json: only *.test.js files run as tests; Node 22 or later', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.scripts.test, 'node --test test/*.test.js');
  assert.equal(pkg.engines.node, '>=22');
  assert.match(read('.github/workflows/test.yml'), /- run: npm test/);
});

test('README: the Slack example is what the code writes for the fixture rows', () => {
  const example = readme.match(/Slack text for three rounds[^\n]*\n\n```\n([\s\S]*?)\n```/)[1];
  const [m] = slackMessages(fixture().rows.slice(0, 3), { label: 'DE', today: '2026-12-08', dateFrom: '2026-12-01', notes: [] });
  assert.equal(example, m.payload.text);
});

test('README: Node 22, Slack docs, public logs, records per round', () => {
  assert.match(readme, /Node 22 or later/);
  assert.match(readme, /https:\/\/docs\.slack\.dev\/messaging\/sending-messages-using-incoming-webhooks\//);
  assert.doesNotMatch(readme, /api\.slack\.com/);
  assert.match(readme, /The Actions logs of a public repository are public too/);
  assert.match(readme, /each round is read on about 8 daily runs/);
  assert.match(readme, /about 3 new rounds a day/);
  assert.match(readme, /only the newest by round date/);
});

test('README: the data licence wording is unchanged', () => {
  assert.ok(readme.includes('Every post ends with `Source: FundingData` and links each round to its source and its FundingData record. On the Free plan the attribution is required on every use; on paid plans, when the data is published outside your organisation.'));
  assert.ok(readme.includes('A plan covers use inside your organisation: a Slack workspace, a Discord server or a private repository of your own team. Posting the rounds where people outside your organisation read them, such as a public Discord server or the issues of a public repository, is publishing the data and needs a [data licence](https://fundingdata.com/pricing#licences). See the [terms](https://fundingdata.com/terms).'));
  assert.ok(readme.includes('MIT, Copyright (c) 2026 Fores Media Limited. The FundingData data is not covered by this licence; its use follows the FundingData [terms](https://fundingdata.com/terms).'));
});

test('workflow: the push is tried up to 3 times; a run from a tag or a commit skips the commit with a warning', () => {
  const commit = workflow.slice(workflow.indexOf('- name: Commit the state file'));
  assert.match(commit, /git symbolic-ref -q HEAD[\s\S]*::warning::[^\n]*not a branch[\s\S]*exit 0/);
  assert.ok(commit.indexOf('git symbolic-ref') < commit.indexOf('git commit'));
  assert.match(commit, /for attempt in 1 2 3; do\n\s+if git pull --rebase && git push; then exit 0; fi\n\s+git rebase --abort/);
  assert.match(commit, /::error::Could not push state\/seen\.json after 3 attempts/);
});
