#!/usr/bin/env node
// Entry point for the workflow and for local runs: node src/cli.js [--dry-run]
import { readConfig, ConfigError } from './config.js';
import { run, DeliveryError } from './run.js';
import { FundingDataError, errorHint } from './fundingdata.js';
import { logSafe, annotation } from './text.js';

try {
  const config = readConfig();
  const s = await run(config);
  if (!s.skipped && typeof s.quotaRemaining === 'number') console.log(`Records left this month after this run: ${s.quotaRemaining}${s.usage?.monthlyRecords ? ` of ${s.usage.monthlyRecords}` : ''}`);
  else if (!s.skipped && s.usage) console.log(`Records this month before this run: ${s.usage.used} used of ${s.usage.monthlyRecords ?? 'unlimited'}`);
} catch (e) {
  // Known failures become an error annotation on the run; anything else prints its stack.
  if (e instanceof ConfigError) console.error(annotation('error', `Configuration: ${e.message}`));
  else if (e instanceof FundingDataError) {
    const hint = errorHint(e);
    console.error(annotation('error', `${e.message}${hint ? ` (${hint})` : ''}`));
  } else if (e instanceof DeliveryError) console.error(annotation('error', e.message));
  else console.error(logSafe(e.stack || String(e)));
  process.exitCode = 1;
}
