// Message formats for Slack, Discord, a GitHub issue and plain text. Every message ends with the
// attribution the FundingData Free plan requires on every use. All text from the API goes through
// clean() (one line, no bare links) before a format escapes its own syntax.
//
// messagesFor() returns [{ payload, rows }]: the rows each message carries, so the run can record
// a message's rounds in the state file as soon as that message is delivered.

import { clean, money, plural } from './text.js';

export const ATTRIBUTION = 'Source: FundingData';
export const SITE = 'https://fundingdata.com';
export const DISCORD_LIMIT = 2000;
// Slack recommends keeping a message's text under 4,000 characters.
export const SLACK_LIMIT = 3500;
const URL_MAX = 500;

export function recordUrl(row) {
  return `${SITE}/r/${encodeURIComponent(clean(row.id, 40))}`;
}

const disclosed = (n) => Number.isFinite(n) && n > 0;

export function amountLabel(row) {
  if (!disclosed(row.amountUSD)) return 'undisclosed';
  const usd = money(row.amountUSD);
  const currency = /^[A-Z]{3}$/.test(String(row.currency ?? '')) ? row.currency : null;
  if (currency && currency !== 'USD' && disclosed(row.amountNative)) return `${money(row.amountNative, currency)} (${usd})`;
  return usd;
}

// stageEstimate: when the source states no stage, the stage bucket of the disclosed amount (<$6M Seed,
// <$20M Series A, <$60M Series B, <$150M Series C, else Growth); null when no amount is disclosed.
// Shown as "stage not stated (estimate: X)", never as the stage, and only next to a disclosed amount.
export function stageLabel(row) {
  const stage = clean(row.stage, 40);
  if (stage) return stage;
  const estimate = clean(row.stageEstimate, 40);
  return estimate && disclosed(row.amountUSD) ? `stage not stated (estimate: ${estimate})` : 'stage not stated';
}

// null: the lead field is empty for this record; []: the source names no lead.
function leadNames(row) {
  if (!Array.isArray(row.leadInvestors)) return null;
  return row.leadInvestors.map((n) => clean(n, 100)).filter(Boolean);
}

export function leadLabel(row) {
  const names = leadNames(row);
  if (!names) return 'lead not extracted';
  return names.length ? `led by ${clean(names.join(', '), 400)}` : 'no lead named in source';
}

// Source links come from third-party articles. Only http(s) URLs without user info and of at most
// 500 characters are kept, and the characters that could end a Slack <url|label>, a Markdown (url)
// or a table cell are percent-encoded.
export function safeUrl(raw) {
  if (!raw) return null;
  let u;
  try { u = new URL(String(raw)); } catch { return null; }
  if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return null;
  const href = u.href.replace(/[|()<>"'`\[\]\\\s]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
  return href.length > URL_MAX ? null : href;
}

export function safeDate(d) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(d ?? '')) ? String(d) : 'date not stated';
}

// The publisher's name, else the source's host name. The host name comes from a checked URL and is
// shown only as the label of that same link, so it is not broken like a domain in a name.
export function sourceOf(row) {
  const url = safeUrl(row.citation?.url);
  const host = url ? new URL(url).hostname.replace(/^www\./, '').slice(0, 80) : '';
  const publisher = clean(row.citation?.publisher, 80) || host || 'source';
  return { url, publisher };
}

// Everything a format shows for one round, already cleaned.
function view(row) {
  const { url, publisher } = sourceOf(row);
  return {
    company: clean(row.company, 150) || 'company not named',
    place: [clean(row.geo, 40), clean(row.sector, 60)].filter(Boolean).join(', '),
    amount: amountLabel(row),
    stage: stageLabel(row),
    lead: leadLabel(row),
    leads: leadNames(row),
    date: safeDate(row.date),
    url,
    publisher,
    record: recordUrl(row),
    id: clean(row.id, 40),
  };
}

// Footer notes: rounds left out by the post cap or the record cap. maxRecords is the variable;
// limit is what this run could read after the month's remaining records.
export function notes({ newCount, postedCount, maxPosts, total, read, dateFrom, maxRecords, limit = maxRecords }) {
  const out = [];
  const left = newCount - postedCount;
  if (left > 0) out.push(`${plural(left, 'more new round')} ${left === 1 ? 'was' : 'were'} not posted (FUNDING_MAX_POSTS = ${maxPosts}).`);
  if (typeof total === 'number' && total > read) {
    const cap = limit < maxRecords ? `FUNDING_MAX_RECORDS = ${maxRecords}; ${plural(limit, 'record')} left this month` : `FUNDING_MAX_RECORDS = ${maxRecords}`;
    out.push(`${plural(total, 'round')} ${total === 1 ? 'matches' : 'match'} the filters since ${dateFrom}; this run read the newest ${read} (${cap}).`);
  }
  return out;
}

// The first post of a repository covers the whole look-back window; later posts only new rounds.
export function firstRunLine(ctx) {
  return `First run: rounds dated ${ctx.dateFrom} or later. Later runs post only rounds not posted before.`;
}

// Splits a post into messages of at most `limit` characters. The header opens the first message,
// the notes close the last, and every message ends with the attribution line.
function split(header, items, footerNotes, attribution, limit) {
  const tail = attribution.length + 1;
  const messages = [];
  let cur = { lines: [...header], rows: [], len: header.join('\n').length };
  const add = (line, row) => {
    if (line.length > limit - tail - 2) line = `${line.slice(0, limit - tail - 3)}…`;
    if (cur.lines.length && cur.len + 1 + line.length + tail > limit) {
      messages.push(cur);
      cur = { lines: [], rows: [], len: -1 };
    }
    cur.lines.push(line);
    cur.len += 1 + line.length;
    if (row) cur.rows.push(row);
  };
  for (const { line, row } of items) add(line, row);
  for (const n of footerNotes) add(n, null);
  messages.push(cur);
  return messages.map((m) => ({ text: [...m.lines, attribution].join('\n'), rows: m.rows }));
}

function header(ctx, rows, bold, esc) {
  const lines = [`${bold('New funding rounds')} · ${esc(clean(ctx.label, 200))} · ${rows.length} new`];
  if (ctx.firstRun) lines.push(esc(firstRunLine(ctx)));
  return lines;
}

// ---- Slack (incoming webhook, mrkdwn) ----
// Slack decodes only &amp; &lt; &gt;. Its formatting characters (* _ ~ `) cannot be escaped, so in
// text from the API each one gets a zero-width space on both sides: it shows as written and no
// longer opens or closes bold, italics, strike-through or code.
const slackEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const slackText = (s) => slackEsc(s).replace(/[*_~`]/g, '\u200b$&\u200b');

export function slackLine(row) {
  const v = view(row);
  const src = v.url ? `<${v.url}|${slackText(v.publisher)}>` : slackText(v.publisher);
  return `• *${slackText(v.company)}*${v.place ? ` (${slackText(v.place)})` : ''}: ${slackEsc(v.amount)}, ${slackText(v.stage)}, ${slackText(v.lead)}. ${v.date} · ${src} · <${v.record}|record>`;
}

export function slackMessages(rows, ctx) {
  const parts = split(
    header(ctx, rows, (s) => `*${s}*`, slackEsc),
    rows.map((row) => ({ line: slackLine(row), row })),
    (ctx.notes || []).map(slackEsc),
    `${ATTRIBUTION} (<${SITE}|fundingdata.com>)`,
    SLACK_LIMIT,
  );
  return parts.map(({ text, rows: r }) => ({ payload: { text, unfurl_links: false, unfurl_media: false }, rows: r }));
}

// ---- Discord (webhook, markdown, 2,000 characters a message) ----
// Backslash-escapes Markdown, heading (#), quote (>) and <…> syntax (mentions, channels, timestamps).
const discordEsc = (s) => String(s).replace(/([\\*_~`|<>\[\]#])/g, '\\$1');

export function discordLine(row) {
  const v = view(row);
  const src = v.url ? `[${discordEsc(v.publisher)}](${v.url})` : discordEsc(v.publisher);
  return `• **${discordEsc(v.company)}**${v.place ? ` (${discordEsc(v.place)})` : ''}: ${discordEsc(v.amount)}, ${discordEsc(v.stage)}, ${discordEsc(v.lead)}. ${v.date} · ${src} · [record](${v.record})`;
}

export function discordMessages(rows, ctx) {
  const parts = split(
    header(ctx, rows, (s) => `**${s}**`, discordEsc),
    rows.map((row) => ({ line: discordLine(row), row })),
    (ctx.notes || []).map((n) => `*${discordEsc(n)}*`),
    `${ATTRIBUTION} (<${SITE}>)`,
    DISCORD_LIMIT,
  );
  // flags 4 = SUPPRESS_EMBEDS (no link previews); allowed_mentions empty = no pings from company names.
  return parts.map(({ text, rows: r }) => ({ payload: { content: text, flags: 4, allowed_mentions: { parse: [] } }, rows: r }));
}

// ---- GitHub issue (markdown table) ----
// Table cell for cleaned text: escape &, < and > (so no HTML or encoded "@"), backslash-escape
// Markdown characters, and put a zero-width joiner after "@" so a name cannot mention a GitHub user
// or team.
const cell = (s) => clean(s, 400)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/([\\`*_[\]()|$~#!])/g, '\\$1')
  .replace(/@(?=\w)/g, '@\u200d');

export function issuePayload(rows, ctx) {
  const head = '| Date | Company | HQ | Sector | Stage | Amount | Lead(s) | Source | Record |\n|---|---|---|---|---|---|---|---|---|';
  const body = rows.map((r) => {
    const v = view(r);
    const lead = v.leads ? (v.leads.length ? v.leads.join(', ') : 'none named in source') : 'not extracted';
    return `| ${v.date} | ${cell(v.company)} | ${cell(r.geo)} | ${cell(r.sector)} | ${cell(v.stage)} | ${cell(v.amount)} | ${cell(lead)} | ${v.url ? `[${cell(v.publisher)}](${v.url})` : cell(v.publisher)} | [${cell(v.id)}](${v.record}) |`;
  });
  const label = clean(ctx.label, 200);
  const parts = [`New funding rounds · ${cell(label)} · ${rows.length} new`, ''];
  if (ctx.firstRun) parts.push(firstRunLine(ctx), '');
  parts.push(head, ...body, '');
  for (const n of ctx.notes || []) parts.push(`_${n}_`, '');
  parts.push(`${ATTRIBUTION} (${SITE})`);
  const payload = { title: `Funding rounds ${ctx.today}: ${rows.length} new (${label})`, body: parts.join('\n') };
  if (ctx.issueLabel) payload.labels = [ctx.issueLabel];
  return payload;
}

// ---- Plain text (the Actions log) ----
export function textMessage(rows, ctx) {
  const lines = header(ctx, rows, (s) => s, (s) => s);
  for (const r of rows) {
    const v = view(r);
    lines.push(`- ${v.company}${v.place ? ` (${v.place})` : ''}: ${v.amount}, ${v.stage}, ${v.lead}. ${v.date} · ${v.publisher}${v.url ? ` ${v.url}` : ''} · ${v.record}`);
  }
  lines.push(...(ctx.notes || []), `${ATTRIBUTION} (${SITE})`);
  return lines.join('\n');
}

export function messagesFor(target, rows, ctx) {
  switch (target) {
    case 'slack': return slackMessages(rows, ctx);
    case 'discord': return discordMessages(rows, ctx);
    case 'issue': return [{ payload: issuePayload(rows, ctx), rows }];
    default: return [{ payload: textMessage(rows, ctx), rows }];
  }
}

// ---- Notice when the month's records are used up (posted once a month) ----
export function noticeText(reset) {
  return `No FundingData records left on this API key this month. New funding rounds are posted again after the quota resets${reset ? ` on ${reset}` : ''}.`;
}

export function noticePayload(target, { reset, issueLabel } = {}) {
  const text = noticeText(reset);
  if (target === 'slack') return { text, unfurl_links: false, unfurl_media: false };
  if (target === 'discord') return { content: text, flags: 4, allowed_mentions: { parse: [] } };
  if (target === 'issue') {
    const p = { title: `Funding alerts paused: no FundingData records left ${reset ? `until ${reset}` : 'this month'}`, body: text };
    if (issueLabel) p.labels = [issueLabel];
    return p;
  }
  return text;
}
