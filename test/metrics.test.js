'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { clean } = require('../src/clean');
const { summarize, aggregate } = require('../src/metrics');

const data = clean(require('../data/service-usage.json'));

test('error rate is total errors / total requests, not a mean of daily rates', () => {
  const agg = aggregate([
    { requests: 1000, errors: 10, p95_ms: 100, cost_usd: 1 },
    { requests: 9000, errors: 0, p95_ms: 100, cost_usd: 1 },
  ]);
  assert.equal(agg.errorRate, 10 / 10000);
});

test('missing cost days do not count as zero spend per day', () => {
  const agg = aggregate([
    { requests: 1, errors: 0, p95_ms: 1, cost_usd: 100 },
    { requests: 1, errors: 0, p95_ms: 1, cost_usd: null },
  ]);
  assert.equal(agg.costPerDay, 100);
  assert.equal(agg.costMissingDays, 1);
});

test('flags search as getting worse, and only search', () => {
  const s = summarize(data.rows);
  assert.deepEqual(s.attention.map((a) => a.service), ['search']);
  const search = s.services.find((x) => x.service === 'search');
  assert.equal(search.status, 'critical');
  assert.deepEqual(search.reasons.map((r) => r.metric).sort(), ['errorRate', 'p95']);
  assert.ok(search.reasons.every((r) => r.since === '2026-10-21'));
  assert.equal(s.services[0].service, 'search'); // worst first
});

test('the web-gateway gap does not make its spend look like it jumped', () => {
  const wg = summarize(data.rows).services.find((x) => x.service === 'web-gateway');
  assert.notEqual(wg.status, 'watch');
});

test('date range filter: first two weeks show nothing wrong', () => {
  const s = summarize(data.rows, { from: '2026-10-01', to: '2026-10-14' });
  assert.equal(s.dates.length, 14);
  assert.equal(s.attention.length, 0);
});

test('service filter and search narrow the services', () => {
  assert.deepEqual(summarize(data.rows, { services: ['ledger'] }).services.map((x) => x.service), ['ledger']);
  assert.deepEqual(
    summarize(data.rows, { q: 'eu-west' }).services.map((x) => x.service),
    ['reports']
  );
});
