// Zero-dependency HTTP server: JSON API + static dashboard page.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { clean } = require('./clean');
const { summarize, filterRows } = require('./metrics');

const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'service-usage.json');
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function loadData(file = DATA_FILE) {
  return clean(JSON.parse(fs.readFileSync(file, 'utf8')));
}

class BadRequest extends Error {}

function parseFilters(searchParams, known) {
  const services = (searchParams.get('service') || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const s of services) if (!known.services.includes(s)) throw new BadRequest(`unknown service: ${s}`);
  const from = searchParams.get('from') || undefined;
  const to = searchParams.get('to') || undefined;
  for (const [k, v] of [['from', from], ['to', to]]) {
    if (v && !DATE_RE.test(v)) throw new BadRequest(`${k} must be YYYY-MM-DD`);
  }
  if (from && to && from > to) throw new BadRequest('from must be on or before to');
  const q = (searchParams.get('q') || '').slice(0, 100);
  return { services, from, to, q };
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function createServer(data = loadData()) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      if (req.method !== 'GET') return send(405, { error: 'method not allowed' });
      switch (url.pathname) {
        case '/api/services':
          return send(200, { services: data.services, from: data.dates[0], to: data.dates[data.dates.length - 1] });
        case '/api/usage':
          return send(200, { rows: filterRows(data.rows, parseFilters(url.searchParams, data)) });
        case '/api/summary':
          return send(200, summarize(data.rows, parseFilters(url.searchParams, data)));
        case '/api/data-quality':
          return send(200, { issues: data.issues, rowsKept: data.rows.length });
      }
      // Static files from /public only.
      const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      const file = path.normalize(path.join(PUBLIC_DIR, rel));
      if (!file.startsWith(PUBLIC_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        return send(404, { error: 'not found' });
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    } catch (err) {
      if (err instanceof BadRequest) return send(400, { error: err.message });
      console.error(err);
      send(500, { error: 'internal error' });
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const data = loadData();
  console.log(`Loaded ${data.rows.length} rows; ${data.issues.length} data-quality notes.`);
  createServer(data).listen(port, () => console.log(`Dashboard: http://localhost:${port}`));
}

module.exports = { createServer, loadData, parseFilters };
