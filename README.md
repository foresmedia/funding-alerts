# funding-alerts

A GitHub Actions template. Once a day it reads new funding rounds from the [FundingData](https://fundingdata.com) API, keeps the ones that match your filters (country or region, sector, stage, minimum amount) and posts them to a Slack channel, a Discord channel or a GitHub issue. A state file in the repository records what was handled, so a round is posted once.

Node 22 or later, no dependencies. MIT licence.

## A post

Slack text for three rounds (company names and links here are the placeholders from `test/fixtures/rounds.json`; the filter is `FUNDING_COUNTRY=DE`):

```
*New funding rounds* · DE · 3 new
• *Example Robotics GmbH* (DE, Robotics): EUR 10.0M ($11.6M), Series A, led by Sample Ventures, Test &amp; Partners. 2026-12-07 · <https://news.example.org/example-robotics-series-a|Example News> · <https://fundingdata.com/r/i900004|record>
• *Placeholder Health* (DE, HealthTech): $2.5M, stage not stated (estimate: Seed), no lead named in source. 2026-12-06 · <https://www.example.com/placeholder-health|example.com> · <https://fundingdata.com/r/i900003|record>
• *Demo &lt;Labs&gt; | AI* (DE, AI): undisclosed, Seed, lead not extracted. 2026-12-05 · <https://blog.example.net/demo-labs|Example Blog> · <https://fundingdata.com/r/i900002|record>
Source: FundingData (<https://fundingdata.com|fundingdata.com>)
```

Each line has the company, HQ country and sector, the amount (in the source currency with the USD figure when the source currency is not USD; `$30K`, `$11.6M`, `$1.5B`), the stage, the lead investors, the round date, a link to the source article and a link to the FundingData record.

- `stage not stated (estimate: Seed)`: the source gave no stage; the estimate is the stage bucket of the disclosed amount (<$6M Seed, <$20M Series A, <$60M Series B, <$150M Series C, else Growth). No estimate is shown when the amount is undisclosed.
- `no lead named in source`: the source names no lead investor. `lead not extracted`: the lead field is empty for this record.
- The first post of a repository has a second line, `First run: rounds dated YYYY-MM-DD or later. Later runs post only rounds not posted before.`, because it lists every matching round of the last `FUNDING_LOOKBACK_DAYS` days.

Names are printed as plain text: line breaks in a name are removed, a web address or domain name in a name is not turned into a link, and in Slack the characters `*`, `_`, `~` and `` ` `` in a name do not change the formatting. A long post is split into several messages (Slack at 3,500 characters, Discord at 2,000); each message ends with the `Source: FundingData` line. Discord messages have mentions and link previews off. An issue gets one table per run.

## Setup

1. Create a repository from this template: **Use this template → Create a new repository**. Choose **Private** if the posts, the issues or the state file should stay inside your organisation (see [Data and attribution](#data-and-attribution)). The Actions logs of a public repository are public too: in a public repository a dry run, and `FUNDING_OUTPUT=stdout`, log the number of rounds and their FundingData record ids only, not the rounds.
2. Get an API key: sign in at [fundingdata.com](https://fundingdata.com/login?next=%2Fconsole%23%2Fkeys); the Free plan needs no card.
3. In the new repository open **Settings → Secrets and variables → Actions**.
   - **Secrets**: `FUNDINGDATA_API_KEY`, and one of `SLACK_WEBHOOK_URL` ([Slack incoming webhook](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks/)) or `DISCORD_WEBHOOK_URL` (Discord: channel settings → Integrations → Webhooks). For GitHub issues no secret is needed; set the variable `FUNDING_OUTPUT` to `issue`. The run checks the form of a webhook URL before it reads any records, and never prints the URL.
   - **Variables**: the filters from the table below. Leave a variable unset for no filter.
4. **Actions → funding-alerts → Run workflow** with **dry run** ticked. The log shows the messages the run would post. A dry run sends nothing and leaves the state file unchanged.
5. Run it once with **dry run** unticked, or wait for the daily run (07:23 UTC; change the `cron` line in `.github/workflows/funding-alerts.yml`).

If you fork the repository instead of using the template, GitHub turns off workflows in the fork until you enable them in the **Actions** tab.

## Variables

| Variable | Values | Default |
|---|---|---|
| `FUNDING_COUNTRY` | HQ country as an ISO 3166 alpha-2 code (`DE`, `GB`, `IN`, `US` …), or a region: `Africa`, `Americas`, `Asia`, `Europe`, `MENA`, `Oceania` | all |
| `FUNDING_SECTOR` | one sector label as [`/v1/facets`](https://fundingdata.com/docs) lists it, e.g. `AI`, `Fintech`, `Robotics` | all |
| `FUNDING_STAGE` | `Pre-Seed`, `Seed`, `Series A` … `Series F`, `Growth`, `Undisclosed` | all |
| `FUNDING_INCLUDE_ESTIMATED` | `true`: the stage filter also matches rounds whose stage FundingData estimated (paid plans) | `false` |
| `FUNDING_MIN_AMOUNT_USD` | smallest disclosed round size in US dollars, e.g. `1000000` | none |
| `FUNDING_OUTPUT` | `auto` (Slack if its secret is set, else Discord, else the log), `slack`, `discord`, `issue`, `stdout` | `auto` |
| `FUNDING_ISSUE_LABEL` | label added to each issue | none |
| `FUNDING_LOOKBACK_DAYS` | how many days back each run reads, 1–60 | `7` |
| `FUNDING_MAX_RECORDS` | most rounds read per run, 1–1000 | `25` |
| `FUNDING_MAX_POSTS` | most rounds posted per run, 1–100 | `15` |
| `FUNDING_DRY_RUN` | `true`: runs print instead of posting, scheduled runs and manual runs with **dry run** unticked alike | `false` |

A value outside the API's vocabulary stops the run with the API's list of allowed values in the log.

A run in GitHub Actions, scheduled or started by hand with **dry run** unticked, fails before it reads any records when `FUNDING_OUTPUT` is `auto` and neither webhook secret is set, with a message saying so. To keep the rounds in the log on purpose, set `FUNDING_OUTPUT` to `stdout`.

## Records and limits

FundingData counts records: one record is one row returned. The [Free plan](https://fundingdata.com/pricing) has 1,000 records a month, up to 25 rows a call and 100 requests a day; its lists cover the last 12 months.

Each run makes one call to `/v1/usage`, which is not counted, and then reads at most `FUNDING_MAX_RECORDS` rows from `/v1/rounds`. With the defaults that is at most 25 records a day, 775 in a 31-day month.

A run reads every matching round dated within the last `FUNDING_LOOKBACK_DAYS` days, including rounds an earlier run already posted, and each row read counts. With the default of 7 days, each round is read on about 8 daily runs. 25 records a run therefore cover about 3 new rounds a day: a Free key covers a filter such as one country or one sector, not all rounds.

When more rounds match than `FUNDING_MAX_RECORDS`, the run reads only the newest by round date, and the post says how many matched. A round added to FundingData more than `FUNDING_LOOKBACK_DAYS` days after its round date is not read.

When fewer records are left than `FUNDING_MAX_RECORDS`, the run reads only what is left. Records left are the month's remaining records plus prepaid credits, which are spent after the month's quota, and no more than the key's own monthly budget when its owner set one (all from `/v1/usage`). When none are left, the run reads no rounds, writes a warning in the Actions log, and posts one line to the channel saying so, once a month. The first run after the monthly reset continues.

When the account's daily request limit is reached (`429 daily_key_limit`), the run fails without a retry; the limit resets at 00:00 UTC.

## The state file

`state/seen.json` holds the FundingData record ids handled so far, with the date each was handled, and for each round with a disclosed amount a short hash of company and USD amount. It holds no company names or amounts. A live run that reads rounds always changes it (at least `lastRun`, the time of the run), so the workflow commits it after each such run (`state: rounds handled YYYY-MM-DD`, as `github-actions[bot]`): one commit a day with the daily schedule.

- A record id in the file is not posted again.
- A second record for the same round is skipped: the same FundingData company id and USD amount, or, for a record without a company id, the same company name (legal forms such as GmbH or Inc. at the end of the name removed) and USD amount.
- When more rounds are new than `FUNDING_MAX_POSTS`, the rest are recorded as handled and the post says how many were left out.
- Each message is recorded as soon as it is delivered. When a later message fails, the workflow still commits the file, so the next run does not post the delivered messages again, and its post has no `First run` line. A webhook that answers 429 or 5xx is tried up to three times, waiting as long as its Retry-After says (at most 60 seconds). A network error (connection reset, no answer within 30 seconds) is tried again the same way; when the first attempt reached the channel before the connection broke, the message can arrive twice.
- `quotaNotice` is the month (`YYYY-MM`) of the last notice that no records were left.
- Entries older than three times `FUNDING_LOOKBACK_DAYS`, and at least 30 days, are removed.

The commit step pulls with rebase before it pushes, up to three times, so a commit made to the branch during the run does not stop the push. If the branch does not accept pushes from the workflow (branch protection), the commit step fails and the next run posts the same rounds again. A manual run started from a tag or a commit instead of a branch does not commit the file, and says so in a warning.

## Data and attribution

Every post ends with `Source: FundingData` and links each round to its source and its FundingData record. On the Free plan the attribution is required on every use; on paid plans, when the data is published outside your organisation.

A plan covers use inside your organisation: a Slack workspace, a Discord server or a private repository of your own team. Posting the rounds where people outside your organisation read them, such as a public Discord server or the issues of a public repository, is publishing the data and needs a [data licence](https://fundingdata.com/pricing#licences). See the [terms](https://fundingdata.com/terms).

FundingData also sends feeds itself: the Free plan has one daily email feed, paid plans add Slack, signed webhooks and feed URLs ([pricing](https://fundingdata.com/pricing)).

## Run it locally

```bash
FUNDINGDATA_API_KEY=your-key FUNDING_COUNTRY=DE node src/cli.js --dry-run
```

`--dry-run` (or `DRY_RUN=true`) prints the messages and does not write `state/seen.json`. Without it and without a webhook, a local run prints the messages and updates the state file.

To run `src/cli.js` from a workflow of your own, set `FUNDING_REPO_PUBLIC` to `false` for a private repository. Without the variable, a run in GitHub Actions treats the repository as public and logs counts and record ids only.

```bash
npm test
```

runs the tests (Node's built-in test runner, no network). `node scripts/check-secrets.mjs` fails if a file in the repository (every file git tracks or would add, any extension) looks like it holds a key, token, webhook URL or email address.

## Files

| Path | What it does |
|---|---|
| `.github/workflows/funding-alerts.yml` | daily and manual run, commits the state file |
| `.github/workflows/test.yml` | tests and secret check on push and pull request |
| `src/cli.js` | entry point |
| `src/config.js` | reads and checks the variables and the webhook URLs |
| `src/fundingdata.js` | API client: `X-Api-Key` header, cursor paging, one retry on a short-term 429 or a 5xx |
| `src/run.js` | one run: budget, fetch, select, post, state |
| `src/format.js` | Slack, Discord, issue and plain-text messages |
| `src/text.js` | names as one line of plain text, amounts, safe log lines |
| `src/state.js` | state file: load, save, duplicate keys, pruning |
| `scripts/check-secrets.mjs` | secret check |
| `state/seen.json` | the state file |

API reference: [fundingdata.com/docs](https://fundingdata.com/docs) and [openapi.json](https://fundingdata.com/openapi.json).

## Licence

MIT, Copyright (c) 2026 Fores Media Limited. The FundingData data is not covered by this licence; its use follows the FundingData [terms](https://fundingdata.com/terms).
