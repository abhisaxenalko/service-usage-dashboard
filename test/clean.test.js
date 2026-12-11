'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { clean } = require('../src/clean');

const row = (o) => ({ date: '2026-10-01', service: 'api', region: 'r1', requests: 1000, errors: 10, p95_ms: 100, cost_usd: 5, ...o });

test('drops exact duplicate rows', () => {
  const { rows, issues } = clean([row(), row()]);
  assert.equal(rows.length, 1);
  assert.equal(issues.filter((i) => i.type === 'duplicate').length, 1);
});

test('null p95 is kept as null, not 0, and flagged', () => {
  const { rows, issues } = clean([row({ p95_ms: null })]);
  assert.equal(rows[0].p95_ms, null);
  assert.ok(issues.some((i) => i.type === 'missing_value'));
});

test('negative cost is excluded from totals and flagged', () => {
  const { rows, issues } = clean([row({ cost_usd: -12 })]);
  assert.equal(rows[0].cost_usd, null);
  assert.ok(issues.some((i) => i.type === 'bad_value'));
});

test('case-variant service name is quarantined, not merged', () => {
  const big = { requests: 500000, errors: 500, p95_ms: 40 };
  const input = [
    row({ service: 'payments', date: '2026-10-01' }),
    row({ service: 'payments', date: '2026-10-02' }),
    row({ service: 'gateway', date: '2026-10-01', ...big }),
    row({ service: 'Payments', date: '2026-10-02', ...big }),
  ];
  const { rows, issues, services } = clean(input);
  assert.deepEqual(services, ['gateway', 'payments']);
  assert.ok(!rows.some((r) => r.service === 'Payments'));
  const note = issues.find((i) => i.type === 'mislabeled');
  assert.match(note.detail, /look like gateway/);
});

test('conflicting rows for the same service+day keep only one', () => {
  const { rows, issues } = clean([row(), row({ requests: 2000 })]);
  assert.equal(rows.length, 1);
  assert.ok(issues.some((i) => i.type === 'conflict'));
});

test('rejects structurally bad rows', () => {
  const { rows } = clean([row({ date: 'yesterday' }), row({ service: '' }), row({ requests: -1 }), row({ errors: 5000 })]);
  assert.equal(rows.length, 0);
});

test('reports gaps in a service\'s daily series', () => {
  const { issues } = clean([row({ date: '2026-10-01' }), row({ date: '2026-10-03' })]);
  assert.ok(issues.some((i) => i.type === 'gap' && i.detail.includes('2026-10-02')));
});

test('real dataset: the known rough edges are all caught', () => {
  const raw = require(path.join(__dirname, '..', 'data', 'service-usage.json'));
  const { rows, issues, services } = clean(raw);
  assert.equal(services.length, 8);
  assert.equal(rows.length, 239); // 241 - 1 duplicate - 1 quarantined
  const types = issues.map((i) => i.type).sort();
  assert.deepEqual(types, ['bad_value', 'duplicate', 'gap', 'mislabeled', 'missing_value', 'missing_value']);
  // Payments-API row must not inflate payments-api traffic.
  const pay = rows.filter((r) => r.service === 'payments-api');
  assert.equal(pay.length, 30);
  assert.ok(pay.every((r) => r.requests < 200000));
});
