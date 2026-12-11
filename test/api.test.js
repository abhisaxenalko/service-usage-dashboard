'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../src/server');

test('API serves summary, validates input, and serves the page', async (t) => {
  const server = createServer();
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const base = `http://localhost:${server.address().port}`;
  const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: r.headers.get('content-type').includes('json') ? await r.json() : await r.text() }; };

  const svcs = await get('/api/services');
  assert.equal(svcs.status, 200);
  assert.equal(svcs.body.services.length, 8);

  const sum = await get('/api/summary?service=search&from=2026-10-15');
  assert.equal(sum.status, 200);
  assert.equal(sum.body.services.length, 1);
  assert.equal(sum.body.services[0].status, 'critical');

  assert.equal((await get('/api/summary?service=nope')).status, 400);
  assert.equal((await get('/api/summary?from=10/01/2026')).status, 400);
  assert.equal((await get('/api/summary?from=2026-10-20&to=2026-10-01')).status, 400);
  assert.equal((await get('/api/usage?service=ledger')).body.rows.length, 30);
  assert.equal((await get('/../package.json')).status, 404);

  const page = await get('/');
  assert.equal(page.status, 200);
  assert.match(page.body, /Service health/);
});
