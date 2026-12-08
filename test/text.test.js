import test from 'node:test';
import assert from 'node:assert/strict';
import { clean, logText, logSafe, annotation, money, plural } from '../src/text.js';

test('clean: one line, whatever the line breaks', () => {
  assert.equal(clean('a\r\nb\rc\nd\u2028e\u2029f\tg'), 'a b c d e f g');
  assert.equal(clean('  many    spaces  '), 'many spaces');
  assert.equal(clean(null), '');
  assert.equal(clean(undefined), '');
});

test('clean: bidirectional overrides are removed', () => {
  assert.equal(clean('Acme \u202eSBL\u202c Labs'), 'Acme SBL Labs');
});

test('clean: no bare link survives in a name', () => {
  const s = clean('Visit https://evil.example/x or www.evil.example or evil.example/path');
  assert.ok(!s.includes('://'), s);
  assert.ok(!/www\./i.test(s), s);
  assert.ok(!/evil\.example\//.test(s), s);
  // A bare domain is broken too (it looks the same): Slack and others link "phish.example".
  assert.equal(clean('phish.example'), 'phish.\u200bexample');
  assert.equal(clean('Example.ai'), 'Example.\u200bai');
  assert.equal(clean('U.S.A. and v1.2 and e.g.'), 'U.S.A. and v1.2 and e.g.'); // no domain: unchanged
});

test('logText: one line for the log, links intact, no workflow command at the start', () => {
  const url = 'https://fundingdata.com/console#/keys';
  assert.equal(logText(`Key not accepted.\r\nKeys: ${url}`), `Key not accepted. Keys: ${url}`);
  assert.equal(logText('a\u200bb\u2060c\ufeffd\u202ee\u2066f'), 'abcdef'); // zero-width and bidi removed
  for (const t of ['::error::x', '  ::set-env name=a::b', '##[group]y']) {
    const s = logText(t);
    assert.ok(!/^\s*::/.test(s) && !/^\s*##\[/.test(s), s);
  }
  assert.equal(logText('x'.repeat(50), 10).length, 10);
});

test('clean: long text is cut with an ellipsis', () => {
  const s = clean('x'.repeat(500), 100);
  assert.equal(s.length, 100);
  assert.ok(s.endsWith('…'));
});

test('logSafe: no log line starts a workflow command', () => {
  const s = logSafe('::error::x\n  ::set-output name=a::b\n##[group]y\nplain :: text');
  for (const line of s.split('\n')) {
    assert.ok(!/^\s*::/.test(line), line);
    assert.ok(!/^\s*##\[/.test(line), line);
  }
  assert.ok(s.endsWith('plain :: text'));
});

test('annotation: one line, % encoded', () => {
  assert.equal(annotation('warning', '50% done\nnext'), '::warning::50%25 done next');
});

test('money: K, M and B', () => {
  const cases = [
    [500, '$500'], [1500, '$1.5K'], [30000, '$30K'], [250000, '$250K'], [999600, '$999.6K'], [999960, '$1.0M'],
    [1e6, '$1.0M'], [11614000, '$11.6M'], [999.96e6, '$1.0B'], [1e9, '$1.0B'], [1.5e9, '$1.5B'], [3.75e9, '$3.75B'],
  ];
  for (const [n, want] of cases) assert.equal(money(n), want, String(n));
  assert.equal(money(1e7, 'EUR'), 'EUR 10.0M');
  assert.equal(money(30000, 'GBP'), 'GBP 30K');
});

test('plural', () => {
  assert.equal(plural(1, 'round'), '1 round');
  assert.equal(plural(2, 'round'), '2 rounds');
  assert.equal(plural(0, 'message'), '0 messages');
});
