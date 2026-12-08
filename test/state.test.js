import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyState, loadState, saveState, selectNew, markHandled, prune, normaliseName, dupKey } from '../src/state.js';
import { fixture } from './helpers.mjs';

const rows = fixture().rows;

test('a second row for the same round (same company id, same amount) is skipped', () => {
  const fresh = selectNew(rows, emptyState());
  assert.deepEqual(fresh.map((r) => r.id), ['i900004', 'i900003', 'i900002']);
});

test('the company id decides when the record has one; the name only when it has none', () => {
  const a = { id: 'a', company: 'Nova', companyId: 'nova-de', amountUSD: 5e6 };
  const b = { id: 'b', company: 'Nova', companyId: 'nova-us', amountUSD: 5e6 };
  const c = { id: 'c', company: 'Nova Robotics GmbH (Berlin)', companyId: 'nova-de', amountUSD: 5e6 };
  assert.deepEqual(selectNew([a, b, c], emptyState()).map((r) => r.id), ['a', 'b'], 'same name, other company: kept; same company, other name: skipped');
  const d = { id: 'd', company: 'Example Robotics GmbH', amountUSD: 2e6 };
  const e = { id: 'e', company: 'Example Robotics', amountUSD: 2e6 };
  assert.deepEqual(selectNew([d, e], emptyState()).map((r) => r.id), ['d']);
});

test('legal suffixes come off the end of a name only', () => {
  assert.equal(normaliseName('Example Robotics GmbH'), normaliseName('Example Robotics'));
  assert.equal(normaliseName('Example Robotics, Inc.'), 'examplerobotics');
  assert.equal(normaliseName('Foo Pvt. Ltd.'), 'foo');
  assert.equal(normaliseName('Acme GmbH & Co. KG'), 'acme');
  assert.equal(normaliseName('Acme Co Robotics'), 'acmecorobotics');
  assert.equal(normaliseName('Coco Robotics'), 'cocorobotics');
  assert.equal(normaliseName('Incredible Labs'), 'incrediblelabs');
  assert.equal(normaliseName('Co'), 'co');
  assert.equal(normaliseName('Limited'), 'limited');
});

test('names in any script; accents removed', () => {
  assert.equal(normaliseName('Müller Technik GmbH'), 'mullertechnik');
  assert.equal(normaliseName('Société Générale SA'), 'societegenerale');
  assert.equal(normaliseName('株式会社テスト'), '株式会社テスト');
  assert.notEqual(normaliseName('テスト'), '');
});

test('no duplicate key for an empty name or a missing amount', () => {
  assert.equal(dupKey({ id: 'x', company: '()', amountUSD: 1e6 }), null);
  assert.equal(dupKey({ id: 'x', company: '— · —', amountUSD: 1e6 }), null);
  assert.equal(dupKey({ id: 'x', company: 'Acme', amountUSD: null }), null);
  const two = [{ id: 'x1', company: '()', amountUSD: 1e6 }, { id: 'x2', company: '...', amountUSD: 1e6 }];
  assert.deepEqual(selectNew(two, emptyState()).map((r) => r.id), ['x1', 'x2']);
  assert.match(dupKey({ id: 'x', company: 'Acme', amountUSD: 1e6 }), /^[0-9a-f]{16}$/);
});

test('rounds handled before are not selected again', () => {
  const s = emptyState();
  markHandled(s, rows.slice(0, 2), '2026-12-08');
  assert.deepEqual(selectNew(rows, s).map((r) => r.id), ['i900002']);
});

test('old entries are pruned', () => {
  const s = emptyState();
  markHandled(s, rows.slice(0, 1), '2026-10-01');
  markHandled(s, rows.slice(1, 2), '2026-12-07');
  prune(s, '2026-12-08', 30);
  assert.deepEqual(Object.keys(s.seen), ['i900003']);
});

test('state file: missing means a first run; save and load round-trip, quota notice month included', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'funding-alerts-'));
  try {
    const path = join(dir, 'state', 'seen.json');
    const first = await loadState(path);
    assert.equal(first.lastRun, null);
    assert.equal(first.quotaNotice, null);
    markHandled(first, rows, '2026-12-08');
    first.lastRun = '2026-12-08T07:00:00.000Z';
    first.quotaNotice = '2026-12';
    await saveState(path, first);
    const text = await readFile(path, 'utf8');
    assert.ok(!/robotics|placeholder|demo/i.test(text), 'no company names in the state file');
    const again = await loadState(path);
    assert.equal(again.lastRun, '2026-12-08T07:00:00.000Z');
    assert.equal(again.quotaNotice, '2026-12');
    assert.equal(Object.keys(again.seen).length, 4);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('dotted legal forms are legal forms: "Foo S.A." and "Foo SA" are one round', () => {
  for (const [a, b] of [['Foo S.A.', 'Foo SA'], ['Foo N.V.', 'Foo NV'], ['Foo B.V.', 'Foo'], ['Foo S.r.l.', 'Foo SRL']]) assert.equal(normaliseName(a), normaliseName(b), a);
  assert.equal(normaliseName('J.P. Morgan'), 'jpmorgan');
  const x = { id: 'x', company: 'Foo S.A.', amountUSD: 3e6 };
  const y = { id: 'y', company: 'Foo SA', amountUSD: 3e6 };
  assert.deepEqual(selectNew([x, y], emptyState()).map((r) => r.id), ['x']);
});
