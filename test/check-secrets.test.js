import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/check-secrets.mjs', import.meta.url));

// Fake secrets, written in parts so this file does not match the patterns itself.
const fakes = {
  'FundingData API key': 'fdk_' + 'a1b2c3d4e5f6g7h8',
  'secret API key (sk-)': 'sk-' + 'proj-abcdefghijklmnopqrstuv',
  'GitHub token': 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123',
  'GitHub fine-grained token': 'github_pat_' + '11ABCDEFG0123456789_abcdefghij',
  'PostHog personal API key': 'phx_' + 'abcdefghijklmnopqrstuvwxyz0123',
  'AWS access key id': 'AKIA' + 'ABCDEFGHIJKLMNOP',
  'Slack webhook URL': 'https://hooks.slack.com/' + 'triggers/T0123/456789/abcdef',
  'Discord webhook URL': 'https://discord.com/api/' + 'v10/webhooks/123456789/abc-DEF_ghi',
};

function check(dir) {
  return spawnSync(process.execPath, [script, dir], { encoding: 'utf8' });
}

async function repo(files) {
  const dir = await mkdtemp(join(tmpdir(), 'check-secrets-'));
  assert.equal(spawnSync('git', ['init', '-q', dir]).status, 0);
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(dir, name, '..'), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  return dir;
}

test('every pattern is found, in files of any extension or none', async () => {
  const files = {};
  Object.values(fakes).forEach((v, i) => { files[i % 2 ? `notes-${i}` : `conf/${i}.ini`] = `value = ${v}\n`; });
  const dir = await repo(files);
  try {
    const r = check(dir);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    for (const label of Object.keys(fakes)) assert.match(r.stderr, new RegExp(`looks like a ${label.replace(/[()]/g, '\\$&')}`), label);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('ignored files are not read; binary files are skipped; a clean repository passes', async () => {
  const dir = await repo({
    '.gitignore': '.env\n',
    '.env': `FUNDINGDATA_API_KEY=${fakes['FundingData API key']}\n`,
    'image.bin': Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(fakes['GitHub token'])]),
    'README': 'Contact: contact@fundingdata.com\n',
  });
  try {
    const r = check(dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /No keys, tokens, webhook URLs or email addresses found/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('an email address other than the allowed ones fails', async () => {
  const dir = await repo({ 'AUTHORS': 'someone' + '@' + 'example.org\n' });
  try {
    const r = check(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /AUTHORS: email address/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a pinned action (uses: actions/checkout@v4.2.2) is not an email address', async () => {
  const dir = await repo({ '.github/workflows/ci.yml': 'steps:\n  - uses: actions/checkout@v4.2.2\n  - uses: actions/setup-node@v4\n' });
  try {
    const r = check(dir);
    assert.equal(r.status, 0, r.stderr);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
