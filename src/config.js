// Reads the run configuration from environment variables (GitHub secrets and repository variables).
// Everything is checked here, before the run spends any records.

import { money } from './text.js';

export const STAGES = ['Pre-Seed', 'Seed', 'Series A', 'Series B', 'Series C', 'Series D', 'Series E', 'Series F', 'Growth', 'Undisclosed'];
export const REGIONS = ['Africa', 'Americas', 'Asia', 'Europe', 'MENA', 'Oceania'];
export const OUTPUTS = ['auto', 'slack', 'discord', 'issue', 'stdout'];

// Webhook URL shapes. A webhook URL is a secret: errors name the variable, never the value.
const WEBHOOKS = {
  slack: {
    name: 'SLACK_WEBHOOK_URL',
    label: 'a Slack incoming webhook URL (https://hooks.slack.com/services/…)',
    re: /^https:\/\/hooks\.slack(?:-gov)?\.com\/(?:services|triggers|workflows)\/[A-Za-z0-9_\-/]+$/,
  },
  discord: {
    name: 'DISCORD_WEBHOOK_URL',
    label: 'a Discord webhook URL (https://discord.com/api/webhooks/…)',
    re: /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[A-Za-z0-9_-]+\/?(?:\?[A-Za-z0-9_=&-]*)?$/,
  },
};

export class ConfigError extends Error {}

const blank = (v) => v === undefined || v === null || String(v).trim() === '';
const truthy = (v) => /^(1|true|yes|on)$/i.test(String(v ?? '').trim());

function intIn(env, name, def, min, max) {
  const raw = env[name];
  if (blank(raw)) return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${name} must be a whole number from ${min} to ${max} (got "${raw}")`);
  return n;
}

function webhook(env, kind) {
  const { name, label, re } = WEBHOOKS[kind];
  const value = String(env[name] ?? '').trim();
  if (value && !re.test(value)) throw new ConfigError(`${name} is set but is not ${label}. The value is not printed because it is a secret.`);
  return value;
}

export function readConfig(env = process.env, argv = process.argv.slice(2)) {
  const apiKey = String(env.FUNDINGDATA_API_KEY ?? '').trim();
  if (!apiKey) throw new ConfigError('FUNDINGDATA_API_KEY is not set. Add it as a repository secret (Settings → Secrets and variables → Actions).');

  const filters = {};
  if (!blank(env.FUNDING_COUNTRY)) {
    const g = String(env.FUNDING_COUNTRY).trim();
    const region = REGIONS.find((r) => r.toLowerCase() === g.toLowerCase());
    if (region) filters.geo = region;
    else if (/^[A-Za-z]{2}$/.test(g)) filters.geo = g.toUpperCase() === 'UK' ? 'GB' : g.toUpperCase();
    else throw new ConfigError(`FUNDING_COUNTRY must be an ISO-3166 alpha-2 code (DE, GB, IN …) or a region (${REGIONS.join(', ')}); got "${g}"`);
  }
  if (!blank(env.FUNDING_SECTOR)) filters.sector = String(env.FUNDING_SECTOR).trim();
  if (!blank(env.FUNDING_STAGE)) {
    const s = String(env.FUNDING_STAGE).trim();
    const stage = STAGES.find((x) => x.toLowerCase() === s.toLowerCase());
    if (!stage) throw new ConfigError(`FUNDING_STAGE must be one of ${STAGES.join(', ')}; got "${s}"`);
    filters.stage = stage;
    if (truthy(env.FUNDING_INCLUDE_ESTIMATED)) filters.includeEstimated = 'true';
  }
  if (!blank(env.FUNDING_MIN_AMOUNT_USD)) {
    const n = Number(String(env.FUNDING_MIN_AMOUNT_USD).replace(/[_,\s]/g, ''));
    if (!Number.isFinite(n) || n < 0) throw new ConfigError(`FUNDING_MIN_AMOUNT_USD must be a number of US dollars, e.g. 1000000; got "${env.FUNDING_MIN_AMOUNT_USD}"`);
    if (n > 0) filters.minAmountUSD = String(n);
  }

  const output = blank(env.FUNDING_OUTPUT) ? 'auto' : String(env.FUNDING_OUTPUT).trim().toLowerCase();
  if (!OUTPUTS.includes(output)) throw new ConfigError(`FUNDING_OUTPUT must be one of ${OUTPUTS.join(', ')}; got "${env.FUNDING_OUTPUT}"`);

  const actions = String(env.GITHUB_ACTIONS ?? '') === 'true';
  const config = {
    apiKey,
    baseUrl: String(env.FUNDINGDATA_BASE_URL || 'https://fundingdata.com').replace(/\/+$/, ''),
    filters,
    lookbackDays: intIn(env, 'FUNDING_LOOKBACK_DAYS', 7, 1, 60),
    maxRecords: intIn(env, 'FUNDING_MAX_RECORDS', 25, 1, 1000),
    maxPosts: intIn(env, 'FUNDING_MAX_POSTS', 15, 1, 100),
    output,
    slackWebhookUrl: webhook(env, 'slack'),
    discordWebhookUrl: webhook(env, 'discord'),
    github: {
      token: String(env.GITHUB_TOKEN ?? '').trim(),
      repository: String(env.GITHUB_REPOSITORY ?? '').trim(),
      label: String(env.FUNDING_ISSUE_LABEL ?? '').trim(),
      apiUrl: String(env.GITHUB_API_URL || 'https://api.github.com').replace(/\/+$/, ''),
    },
    dryRun: truthy(env.DRY_RUN) || argv.includes('--dry-run'),
    // Set by the workflow from the repository's visibility. The Actions log of a public repository
    // is public, so there the log shows counts and record ids only. In GitHub Actions without the
    // variable (cli.js run from another workflow) the repository counts as public.
    repoPublic: blank(env.FUNDING_REPO_PUBLIC) ? actions : truthy(env.FUNDING_REPO_PUBLIC),
    actions,
    statePath: String(env.FUNDING_STATE_PATH || 'state/seen.json'),
  };
  config.target = resolveTarget(config);
  // A live run in GitHub Actions (scheduled or started by hand) that would only print to the log is
  // almost always a missing secret, and it would mark the rounds as handled: stop before reading
  // records, and say so. A local run prints on purpose.
  if (config.actions && config.output === 'auto' && config.target === 'stdout' && !config.dryRun) {
    throw new ConfigError('this run has nowhere to post: FUNDING_OUTPUT is auto and neither SLACK_WEBHOOK_URL nor DISCORD_WEBHOOK_URL is set. Add one of the two secrets, or set the variable FUNDING_OUTPUT to issue (or to stdout to keep the rounds in the log), or run with dry run ticked.');
  }
  return config;
}

// Which channel the run posts to. "auto" picks Slack, then Discord, then the log. Issues are
// opened only with FUNDING_OUTPUT=issue, because GITHUB_TOKEN is always present in Actions.
export function resolveTarget(c) {
  const has = { slack: !!c.slackWebhookUrl, discord: !!c.discordWebhookUrl, issue: !!(c.github.token && c.github.repository), stdout: true };
  if (c.output === 'auto') return ['slack', 'discord', 'stdout'].find((t) => has[t]);
  if (!has[c.output]) {
    const need = { slack: 'SLACK_WEBHOOK_URL', discord: 'DISCORD_WEBHOOK_URL', issue: 'GITHUB_TOKEN and GITHUB_REPOSITORY' }[c.output];
    if (c.dryRun) return c.output; // a dry run only prints, so the secret is not needed
    throw new ConfigError(`FUNDING_OUTPUT is "${c.output}" but ${need} is not set`);
  }
  return c.output;
}

// Short factual label of the filters, used in message headers.
export function filterLabel(filters) {
  const parts = [];
  if (filters.geo) parts.push(filters.geo);
  if (filters.sector) parts.push(filters.sector);
  if (filters.stage) parts.push(filters.includeEstimated ? `${filters.stage} (incl. estimates)` : filters.stage);
  if (filters.minAmountUSD) parts.push(`≥ ${money(Number(filters.minAmountUSD))}`);
  return parts.length ? parts.join(' · ') : 'all rounds';
}
