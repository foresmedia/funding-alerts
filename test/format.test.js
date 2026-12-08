import test from 'node:test';
import assert from 'node:assert/strict';
import {
  amountLabel, stageLabel, leadLabel, slackLine, discordLine, slackMessages, discordMessages, issuePayload, textMessage,
  messagesFor, noticePayload, notes, safeUrl, ATTRIBUTION, DISCORD_LIMIT, SLACK_LIMIT,
} from '../src/format.js';
import { fixture, manyRows } from './helpers.mjs';

const rows = fixture().rows;
const ctx = { label: 'DE', today: '2026-12-08', dateFrom: '2026-12-01', notes: [] };

test('amounts: K, M and B; native currency first; undisclosed stays undisclosed', () => {
  assert.equal(amountLabel(rows[0]), 'EUR 10.0M ($11.6M)');
  assert.equal(amountLabel(rows[1]), '$2.5M');
  assert.equal(amountLabel(rows[2]), 'undisclosed');
  assert.equal(amountLabel({ amountUSD: 30000, currency: 'USD' }), '$30K');
  assert.equal(amountLabel({ amountUSD: 1.5e9, currency: 'USD' }), '$1.5B');
  assert.equal(amountLabel({ amountUSD: 40000, amountNative: 37000, currency: 'EUR' }), 'EUR 37K ($40K)');
  assert.equal(amountLabel({ amountUSD: 1e6, amountNative: 1e6, currency: 'not a code' }), '$1.0M');
});

test('stage: an estimate is not shown as the stage', () => {
  assert.equal(stageLabel(rows[0]), 'Series A');
  assert.equal(stageLabel(rows[1]), 'stage not stated (estimate: Seed)');
});

test('an estimate is shown only when the amount is known', () => {
  assert.equal(stageLabel({ stage: null, stageEstimate: 'Seed', amountUSD: 2.5e6 }), 'stage not stated (estimate: Seed)');
  assert.equal(stageLabel({ stage: null, stageEstimate: 'Growth', amountUSD: null }), 'stage not stated');
  assert.equal(stageLabel({ stage: 'Series A', stageEstimate: null, amountUSD: null }), 'Series A');
});

test('leads: named, none named, not extracted', () => {
  assert.equal(leadLabel(rows[0]), 'led by Sample Ventures, Test & Partners');
  assert.equal(leadLabel(rows[1]), 'no lead named in source');
  assert.equal(leadLabel(rows[2]), 'lead not extracted');
});

test('Slack: escaped text, source and record links, attribution, no unfurls', () => {
  const [m] = slackMessages(rows.slice(0, 3), ctx);
  const p = m.payload;
  assert.match(p.text, /^\*New funding rounds\* · DE · 3 new\n/);
  assert.match(p.text, /\*Demo &lt;Labs&gt; \| AI\*/);
  assert.match(p.text, /Test &amp; Partners/);
  assert.match(p.text, /<https:\/\/news\.example\.org\/example-robotics-series-a\|Example News>/);
  assert.match(p.text, /<https:\/\/fundingdata\.com\/r\/i900004\|record>/);
  assert.match(p.text, /\|example\.com>/); // publisher falls back to the host name
  assert.ok(p.text.split('\n').pop().startsWith(ATTRIBUTION));
  assert.equal(p.unfurl_links, false);
  assert.deepEqual(m.rows.map((r) => r.id), ['i900004', 'i900003', 'i900002']);
});

test('Slack: a long post is split; every message within the limit and with the attribution', () => {
  const many = manyRows(80, rows[0]);
  const msgs = slackMessages(many, { ...ctx, notes: ['note'] });
  assert.ok(msgs.length > 1, `${msgs.length} message`);
  for (const m of msgs) {
    assert.ok(m.payload.text.length <= SLACK_LIMIT, `message of ${m.payload.text.length} characters`);
    assert.ok(m.payload.text.split('\n').pop().startsWith(ATTRIBUTION));
    assert.equal(m.payload.text.match(/^• /gm)?.length ?? 0, m.rows.length, 'rows match the lines of each message');
  }
  assert.equal(msgs.flatMap((m) => m.rows).length, 80);
  assert.match(msgs.at(-1).payload.text, /\nnote\n/);
  assert.match(msgs[0].payload.text, /^\*New funding rounds\*/);
});

test('Discord: every message within 2,000 characters, with the attribution; no pings or embeds', () => {
  const many = manyRows(80, { ...rows[0], company: 'x' }).map((r, i) => ({ ...r, company: `Company ${i} @everyone` }));
  const msgs = discordMessages(many, { ...ctx, notes: ['note'] });
  assert.ok(msgs.length > 1);
  for (const { payload, rows: r } of msgs) {
    assert.ok(payload.content.length <= DISCORD_LIMIT, `message of ${payload.content.length} characters`);
    assert.equal(payload.flags, 4);
    assert.deepEqual(payload.allowed_mentions, { parse: [] });
    assert.ok(payload.content.split('\n').pop().startsWith(ATTRIBUTION));
    assert.equal(payload.content.match(/^• /gm)?.length ?? 0, r.length);
  }
  assert.equal(msgs.flatMap((m) => m.rows).length, 80);
});

test('Discord: headings, quotes and <…> syntax in names are escaped', () => {
  const row = { ...rows[0], company: '# Big > <@123> <#456> <t:1:R>', leadInvestors: ['-# small'] };
  const line = discordLine(row);
  assert.ok(!line.includes('<@123>') && !line.includes('<#456>') && !line.includes('<t:1:R>'), line);
  assert.match(line, /\\# Big \\> \\<@123\\>/);
  const [{ payload }] = discordMessages([{ ...row, company: '\n# Heading\n> quote' }], ctx);
  for (const l of payload.content.split('\n')) assert.ok(!/^[#>]/.test(l) && !l.startsWith('-#'), l);
});

test('names with line breaks or bare links stay one line and unlinked in every format', () => {
  const row = { ...rows[0], company: 'Acme\rInc | x\nhttps://evil.example/a www.evil.example' };
  const outputs = {
    slack: slackLine(row),
    discord: discordLine(row),
    issue: issuePayload([row], ctx).body.split('\n').find((l) => l.startsWith('| 2026')),
    text: textMessage([row], ctx).split('\n')[1],
  };
  for (const [name, s] of Object.entries(outputs)) {
    assert.ok(!/[\r\n]/.test(s), `${name}: ${JSON.stringify(s)}`);
    assert.ok(!s.includes('https://evil.example') && !/www\.evil/.test(s), `${name}: ${s}`);
  }
  assert.ok(outputs.issue.includes('Acme Inc \\| x'), outputs.issue);
});

test('GitHub issue: table with escaped pipes, dated title, label', () => {
  const p = issuePayload(rows.slice(0, 3), { ...ctx, issueLabel: 'funding' });
  assert.equal(p.title, 'Funding rounds 2026-12-08: 3 new (DE)');
  assert.match(p.body, /Demo &lt;Labs&gt; \\\| AI/);
  assert.match(p.body, /\| none named in source \|/);
  assert.match(p.body, /\| not extracted \|/);
  assert.deepEqual(p.labels, ['funding']);
  assert.match(p.body, /Source: FundingData \(https:\/\/fundingdata\.com\)$/);
});

test('text message lists each round with its source URL', () => {
  const t = textMessage(rows.slice(0, 2), ctx);
  assert.match(t, /Example Robotics GmbH \(DE, Robotics\): EUR 10\.0M \(\$11\.6M\), Series A, led by Sample Ventures, Test & Partners\. 2026-12-07 · Example News https:\/\/news\.example\.org/);
  assert.ok(t.endsWith('Source: FundingData (https://fundingdata.com)'));
});

test('first run: every format opens with a line saying what the post covers', () => {
  const first = { ...ctx, firstRun: true };
  for (const target of ['slack', 'discord', 'issue', 'stdout']) {
    const text = (m) => (typeof m === 'string' ? m : m.text ?? m.content ?? m.body);
    const withLine = text(messagesFor(target, rows.slice(0, 1), first)[0].payload);
    const without = text(messagesFor(target, rows.slice(0, 1), ctx)[0].payload);
    assert.match(withLine, /First run: rounds dated 2026-12-01 or later\. Later runs post only rounds not posted before\./, target);
    assert.doesNotMatch(without, /First run/, target);
  }
});

test('footer notes: what was left out, with plurals, and the shrunk read limit apart from the variable', () => {
  assert.deepEqual(notes({ newCount: 5, postedCount: 2, maxPosts: 2, total: 40, read: 25, dateFrom: '2026-12-01', maxRecords: 25 }), [
    '3 more new rounds were not posted (FUNDING_MAX_POSTS = 2).',
    '40 rounds match the filters since 2026-12-01; this run read the newest 25 (FUNDING_MAX_RECORDS = 25).',
  ]);
  assert.deepEqual(notes({ newCount: 3, postedCount: 2, maxPosts: 2, total: 4, read: 2, dateFrom: '2026-12-01', maxRecords: 25, limit: 2 }), [
    '1 more new round was not posted (FUNDING_MAX_POSTS = 2).',
    '4 rounds match the filters since 2026-12-01; this run read the newest 2 (FUNDING_MAX_RECORDS = 25; 2 records left this month).',
  ]);
  assert.deepEqual(notes({ newCount: 2, postedCount: 2, maxPosts: 15, total: 2, read: 2, dateFrom: 'x', maxRecords: 25 }), []);
});

test('the no-records notice: one line for each channel', () => {
  assert.equal(noticePayload('slack', { reset: '2027-01-01' }).text, 'No FundingData records left on this API key this month. New funding rounds are posted again after the quota resets on 2027-01-01.');
  assert.deepEqual(noticePayload('discord', { reset: null }).allowed_mentions, { parse: [] });
  const issue = noticePayload('issue', { reset: '2027-01-01', issueLabel: 'funding' });
  assert.equal(issue.title, 'Funding alerts paused: no FundingData records left until 2027-01-01');
  assert.deepEqual(issue.labels, ['funding']);
});

test('hostile source URLs, dates and names cannot break out of links or mention anyone', () => {
  assert.equal(safeUrl('javascript:alert(1)'), null);
  assert.equal(safeUrl('not a url'), null);
  assert.equal(safeUrl('https://user:pass' + '@news.example.org/a'), null);
  assert.equal(safeUrl(`https://news.example.org/${'a'.repeat(600)}`), null);
  assert.equal(safeUrl('https://news.example.org/a|<!channel>'), 'https://news.example.org/a%7C%3C!channel%3E');
  assert.equal(safeUrl('https://news.example.org/a)[x](https://evil.example)'), 'https://news.example.org/a%29%5Bx%5D%28https://evil.example%29');
  const row = {
    id: 'i900009', company: '@octocat Labs', geo: 'DE', sector: 'AI', stage: 'Seed', amountUSD: 1e6, currency: 'USD',
    leadInvestors: ['@acme/team'], date: '2026-12-07 <!here>',
    citation: { url: 'https://news.example.org/a|<!channel>)[x](https://evil.example)', publisher: 'Example News' },
  };
  const s = slackLine(row);
  assert.ok(!s.includes('<!channel>') && !s.includes('<!here>'), s);
  assert.match(s, /date not stated/);
  const d = discordLine(row);
  assert.ok(!/\]\(https:\/\/evil/.test(d), d);
  const body = issuePayload([row], { label: 'DE', today: '2026-12-08' }).body;
  assert.ok(!body.includes('@octocat') && !body.includes('@acme'), body);
  assert.ok(body.includes('@\u200doctocat') && body.includes('@\u200dacme/team'));
  assert.ok(!body.includes('](https://evil.example)'), body);
  const enc = issuePayload([{ ...row, company: '&#64;octocat [x](https://evil.example) <b>' }], { label: 'DE', today: '2026-12-08' }).body;
  assert.ok(!enc.includes('&#64;') && enc.includes('&amp;\\#64;'), enc);
  assert.ok(!enc.includes('[x](https') && !enc.includes('<b>'), enc);
  const js = slackLine({ ...row, citation: { url: 'javascript:alert(1)', publisher: null } });
  assert.match(js, /· source ·/);
});

test('Slack: * _ ~ and ` in names do not change the formatting', () => {
  const row = { ...rows[0], company: '*Bold* _it_ ~strike~ `code` E*Trade', leadInvestors: ['_Lead_ Capital'], citation: { url: 'https://news.example.org/a', publisher: '*News*' } };
  const line = slackLine(row);
  for (const m of line.matchAll(/[*_~`]/g)) {
    const i = m.index;
    const ours = (line.startsWith('• *') && i === 2) || line.slice(i + 1).startsWith(' (') || line.slice(i + 1).startsWith(':');
    if (ours) continue; // the bold around the company name
    assert.equal(line[i - 1], '\u200b', `before ${m[0]} at ${i}: ${line}`);
    assert.equal(line[i + 1], '\u200b', `after ${m[0]} at ${i}: ${line}`);
  }
  assert.ok(line.startsWith('• *\u200b*\u200bBold'), line);
  assert.ok(line.replace(/\u200b/g, '').startsWith('• **Bold* _it_ ~strike~ `code` E*Trade* (DE, '), 'shows as written');
});
