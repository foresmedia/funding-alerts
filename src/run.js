// One run: check the record budget, fetch the newest matching rounds, drop those already handled,
// post the rest to the configured channel (or print them in a dry run), and record each message's
// rounds in the state file as soon as the message is delivered.

import { createClient, FundingDataError } from './fundingdata.js';
import { filterLabel } from './config.js';
import { loadState, saveState, selectNew, markHandled, prune } from './state.js';
import { messagesFor, noticePayload, notes as footerNotes } from './format.js';
import { logText, logSafe, annotation, plural } from './text.js';

const day = (d) => d.toISOString().slice(0, 10);
const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class DeliveryError extends Error {}

// Seconds to wait before the next attempt: Retry-After (header), or Discord's retry_after in the
// JSON body, else 5 s times the attempt number; at least 1 s, at most 60 s.
function retryWait(res, text, attempt) {
  const header = res.headers.get('retry-after');
  let s = header !== null && header.trim() !== '' ? Number(header) : NaN;
  if (!Number.isFinite(s)) {
    try { s = Number(JSON.parse(text).retry_after); } catch { s = NaN; }
  }
  if (!Number.isFinite(s) || s < 0) s = 5 * attempt;
  return Math.min(Math.max(Math.ceil(s), 1), 60);
}

// A network error in one line, without the URL (a webhook URL is a secret): "fetch failed
// (ECONNRESET)", "The operation was aborted due to timeout (TimeoutError)".
function networkReason(e, url) {
  const message = String(e?.message || e || 'network error').split(url).join('the webhook URL');
  const code = e?.cause?.code || e?.code || (e?.name && e.name !== 'Error' && e.name !== 'TypeError' ? e.name : '');
  return logText(code ? `${message} (${code})` : message, 160);
}

// POST JSON. A 429 or 5xx answer, or a network error (connection reset, timeout, no answer within
// 30 s), is tried again, up to three attempts in all. Errors and log lines name the host only,
// never the URL (a webhook URL is a secret).
export async function postJson(fetchImpl, url, payload, { headers = {}, sleep = defaultSleep, log = () => {}, attempts = 3 } = {}) {
  const host = new URL(url).host;
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(payload), signal: AbortSignal.timeout(30000) });
    } catch (e) {
      const reason = networkReason(e, url);
      if (attempt >= attempts) throw new DeliveryError(`POST ${host} failed: ${reason}`);
      const wait = 5 * attempt;
      log(`POST ${host} failed: ${reason}; waiting ${wait}s before attempt ${attempt + 1} of ${attempts}`);
      await sleep(wait * 1000);
      continue;
    }
    if (res.ok) return res;
    const text = await res.text().catch(() => '');
    if (!(res.status === 429 || res.status >= 500) || attempt >= attempts) {
      throw new DeliveryError(`POST ${host} answered ${res.status}${text ? `: ${logText(text, 200)}` : ''}`);
    }
    const wait = retryWait(res, text, attempt);
    log(`POST ${host} answered ${res.status}; waiting ${wait}s before attempt ${attempt + 1} of ${attempts}`);
    await sleep(wait * 1000);
  }
}

function sender(config, fetchImpl, opts) {
  switch (config.target) {
    case 'slack': return (p) => postJson(fetchImpl, config.slackWebhookUrl, p, opts);
    case 'discord': return (p) => postJson(fetchImpl, config.discordWebhookUrl, p, opts);
    case 'issue': {
      const { token, repository, apiUrl } = config.github;
      const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'funding-alerts' };
      return (p) => postJson(fetchImpl, `${apiUrl}/repos/${repository}/issues`, p, { ...opts, headers });
    }
    default: return async (p) => opts.log(p); // stdout: the message is the log
  }
}

// Records this run may read: the month's remaining records plus prepaid credits (spent after the
// month's quota), capped by this key's own monthly budget when its owner set one. null: no limit
// known (no usage answer, or an unlimited plan without a key budget).
export function recordsLeft(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const n = (v) => (Number.isFinite(v) ? Math.max(v, 0) : null);
  let left = null;
  if (n(usage.remaining) !== null) left = n(usage.remaining) + (n(usage.credits) ?? 0);
  const budget = n(usage.keyBudget?.remaining);
  if (budget !== null) left = left === null ? budget : Math.min(left, budget);
  return left;
}

export async function run(config, { fetchImpl = globalThis.fetch, now = new Date(), log = console.log, sleep = defaultSleep } = {}) {
  const out = (m) => log(logSafe(m));
  const today = day(now);
  const dateFrom = day(new Date(now.getTime() - config.lookbackDays * 86400000));
  const client = createClient({ apiKey: config.apiKey, baseUrl: config.baseUrl, fetchImpl, log: out, sleep });
  const send = sender(config, fetchImpl, { sleep, log: out });
  const label = filterLabel(config.filters);
  const summary = { today, dateFrom, label, target: config.target, dryRun: config.dryRun, read: 0, total: null, new: 0, posted: 0, messages: [], skipped: null, notice: false };

  // The Actions log of a public repository is public: there the log shows counts and record ids,
  // not the rounds (company, amount, investors, sources).
  const quiet = config.repoPublic && (config.dryRun || config.target === 'stdout');
  const printIds = (rows) => {
    out('This repository is public, so its Actions log is public too: the log shows the number of rounds and their FundingData record ids, not the rounds.');
    out(`Record ids: ${rows.map((r) => logText(r.id, 40)).join(', ')}`);
  };

  // No records left this month: a warning in the log, and one notice in the channel per month.
  async function quotaStop(resetsAt) {
    const reset = /^\d{4}-\d{2}-\d{2}/.test(String(resetsAt ?? '')) ? String(resetsAt).slice(0, 10) : null;
    summary.skipped = `no records left this month${reset ? ` (resets ${reset})` : ''}`;
    log(annotation('warning', `FundingData: no records left on this API key this month${reset ? `; the quota resets on ${reset}` : ''}. No rounds were read.`));
    if (config.target === 'stdout') return summary;
    const state = await loadState(config.statePath);
    const month = today.slice(0, 7);
    if (state.quotaNotice === month) {
      out(`The ${config.target} notice about this was posted earlier this month`);
      return summary;
    }
    const notice = noticePayload(config.target, { reset, issueLabel: config.github.label });
    if (config.dryRun) {
      out(`DRY RUN: this notice would go to ${config.target} once this month:`);
      out(JSON.stringify(notice, null, 2));
      return summary;
    }
    await send(notice);
    state.quotaNotice = month;
    await saveState(config.statePath, state);
    summary.notice = true;
    out(`Posted the no-records notice to ${config.target}`);
    return summary;
  }

  // 1. Budget: /v1/usage is not metered. Read no more records than are left.
  let limit = config.maxRecords;
  const usage = await client.usage();
  const left = recordsLeft(usage);
  summary.usage = usage ? { plan: usage.plan, used: usage.used, remaining: usage.remaining, credits: usage.credits ?? null, keyBudgetRemaining: usage.keyBudget?.remaining ?? null, monthlyRecords: usage.monthlyRecords, resetsAt: usage.resetsAt, left } : null;
  if (left !== null) {
    if (left <= 0) return quotaStop(usage.resetsAt);
    if (left < limit) {
      out(`Only ${plural(left, 'record')} left this month; reading at most that many`);
      limit = left;
    }
  }

  // 2. Fetch the newest rounds for the filters.
  let page;
  try {
    page = await client.rounds(config.filters, { dateFrom, maxRecords: limit });
  } catch (e) {
    // The live 402 body carries retryAfter but no resetsAt: the reset comes from /v1/usage then.
    if (e instanceof FundingDataError && e.status === 402) return quotaStop(e.resetsAt ?? usage?.resetsAt);
    throw e;
  }
  const { rows, total, asOf, warnings, quotaRemaining } = page;
  Object.assign(summary, { read: rows.length, total, asOf, quotaRemaining });
  for (const w of warnings) out(`FundingData warning: ${w}`);
  out(`Read ${plural(rows.length, 'round')} (${total ?? '?'} match ${label} since ${dateFrom}); data as of ${logText(asOf ?? 'unknown', 40)}`);

  // 3. Keep the rounds not handled before.
  const state = await loadState(config.statePath);
  const fresh = selectNew(rows, state);
  const toPost = fresh.slice(0, config.maxPosts);
  summary.new = fresh.length;
  summary.firstRun = state.lastRun === null;

  if (toPost.length) {
    const ctx = {
      label,
      today,
      dateFrom,
      firstRun: summary.firstRun,
      issueLabel: config.github.label,
      notes: footerNotes({ newCount: fresh.length, postedCount: toPost.length, maxPosts: config.maxPosts, total, read: rows.length, dateFrom, maxRecords: config.maxRecords, limit }),
    };
    const messages = messagesFor(config.target, toPost, ctx);
    summary.messages = messages.map((m) => m.payload);
    if (config.dryRun) {
      out(`DRY RUN: ${plural(messages.length, 'message')} with ${plural(toPost.length, 'round')} would go to ${config.target}; nothing is sent and the state file is not changed`);
      if (quiet) printIds(toPost);
      else for (const m of messages) out(typeof m.payload === 'string' ? m.payload : JSON.stringify(m.payload, null, 2));
    } else if (config.target === 'stdout') {
      if (quiet) printIds(toPost);
      else out(messages[0].payload);
      summary.posted = toPost.length;
    } else {
      // Record each message as soon as it is delivered: if a later one fails, the next run does not
      // post the delivered ones again (the workflow commits the state file after a failed run too).
      for (const m of messages) {
        await send(m.payload);
        summary.posted += m.rows.length;
        markHandled(state, m.rows, today);
        // Something was delivered: the next run is not a first run, even if a later message fails.
        state.lastRun = now.toISOString();
        await saveState(config.statePath, state);
      }
      out(`Posted ${plural(summary.posted, 'round')} to ${config.target}${messages.length > 1 ? ` in ${plural(messages.length, 'message')}` : ''}`);
    }
  } else {
    out('No new rounds to post');
  }

  // 4. Record every fetched row as handled (posted, or left out by FUNDING_MAX_POSTS), so none repeats.
  if (!config.dryRun) {
    markHandled(state, rows, today);
    prune(state, today, Math.max(config.lookbackDays * 3, 30));
    state.lastRun = now.toISOString();
    await saveState(config.statePath, state);
  }
  return summary;
}
