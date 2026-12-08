// Fails when a file in the repository looks like it holds a key, token, webhook URL or email address.
// It reads every file git lists (tracked files, plus untracked files that are not ignored), whatever
// the extension, and skips binary files. Usage: node scripts/check-secrets.mjs [directory]
// Node 22+, no dependencies.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(process.argv[2] || join(dirname(fileURLToPath(import.meta.url)), '..'));

// The patterns are written so that this file does not match itself.
const patterns = [
  [/fdk_[A-Za-z0-9_-]{12,}/, 'FundingData API key'],
  [/\bsk-[A-Za-z0-9_-]{20,}/, 'secret API key (sk-)'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/, 'GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/, 'GitHub fine-grained token'],
  [/\bphx_[A-Za-z0-9]{20,}/, 'PostHog personal API key'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, 'AWS access key id'],
  [/xox[abprs]-[A-Za-z0-9-]{10,}/, 'Slack token'],
  [/hooks\.slack(?:-gov)?\.com\/(?:services|triggers|workflows)\/[A-Za-z0-9_-]+\/[A-Za-z0-9_/-]+/, 'Slack webhook URL'],
  [/discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[A-Za-z0-9_-]+/, 'Discord webhook URL'],
  [/AIza[0-9A-Za-z_-]{30,}/, 'Google API key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
];
const allowedEmails = new Set(['contact@fundingdata.com', '41898282+github-actions[bot]@users.noreply.github.com']);

let files;
try {
  files = execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], { encoding: 'utf8' }).split('\0').filter(Boolean);
} catch (e) {
  console.error(`check-secrets: cannot list the files of ${root} with git: ${e.message}`);
  process.exit(2);
}

const failures = [];
for (const name of files) {
  let buf;
  try { buf = readFileSync(join(root, name)); } catch { continue; } // deleted in the working tree
  if (buf.includes(0)) continue; // binary
  const text = buf.toString('utf8');
  for (const [re, label] of patterns) if (re.test(text)) failures.push(`${name}: looks like a ${label}`);
  // The domain must end in a letters-only top-level domain, so "actions/checkout@v4.2.2" is not an address.
  for (const m of text.matchAll(/[A-Za-z0-9._%+\-[\]]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g)) {
    if (!allowedEmails.has(m[0].toLowerCase())) failures.push(`${name}: email address ${m[0]}`);
  }
}

if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`No keys, tokens, webhook URLs or email addresses found in ${files.length} files`);
