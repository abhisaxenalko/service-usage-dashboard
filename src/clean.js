// Data cleaning: turns the raw usage export into rows the dashboard can trust,
// and records every change so the page can show what was done and why.
'use strict';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isNonNegNumber(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

/**
 * clean(rawRows) -> { rows, issues, services, dates }
 *
 * Rules (each one produces an entry in `issues`):
 *  1. Exact duplicate rows are dropped.
 *  2. Service names are trimmed; a name that only differs in case from a known
 *     service is NOT auto-merged. It is quarantined, because in this dataset the
 *     odd-cased "Payments-API" row looks like a different service's traffic.
 *     We report which known service it most resembles.
 *  3. Rows with a bad date, missing service, or invalid requests/errors are dropped.
 *  4. errors > requests -> row dropped.
 *  5. Missing/invalid p95_ms -> kept as null (excluded from latency stats, never treated as 0).
 *  6. Negative/invalid cost_usd -> kept as null (excluded from cost totals) and flagged.
 *  7. Two different rows for the same service+day -> keep the first, flag the rest.
 *  8. Days with no row for a service (inside the overall date span) are reported as gaps.
 */
function clean(rawRows) {
  if (!Array.isArray(rawRows)) throw new TypeError('expected an array of rows');
  const issues = [];
  const add = (type, detail, row) => issues.push({ type, detail, row: row ?? null });

  // Pass 1: drop exact duplicates and structurally broken rows.
  const seenExact = new Set();
  const candidates = [];
  for (const raw of rawRows) {
    const key = JSON.stringify(raw);
    if (seenExact.has(key)) {
      add('duplicate', `Exact duplicate of ${raw.service} on ${raw.date} removed`, raw);
      continue;
    }
    seenExact.add(key);

    const service = typeof raw.service === 'string' ? raw.service.trim() : '';
    if (!service || typeof raw.date !== 'string' || !DATE_RE.test(raw.date) || isNaN(Date.parse(raw.date))) {
      add('invalid_row', 'Row with missing service or bad date removed', raw);
      continue;
    }
    if (!isNonNegNumber(raw.requests) || !isNonNegNumber(raw.errors)) {
      add('invalid_row', `${service} on ${raw.date}: requests/errors not a valid count, row removed`, raw);
      continue;
    }
    if (raw.errors > raw.requests) {
      add('invalid_row', `${service} on ${raw.date}: more errors than requests, row removed`, raw);
      continue;
    }
    candidates.push({ ...raw, service });
  }

  // Canonical services = names in their majority spelling. A spelling that appears
  // on only a handful of rows and collides case-insensitively with a canonical name
  // is treated as suspect.
  const counts = new Map();
  for (const r of candidates) counts.set(r.service, (counts.get(r.service) || 0) + 1);
  const byLower = new Map();
  for (const [name, n] of counts) {
    const k = name.toLowerCase();
    if (!byLower.has(k) || byLower.get(k).n < n) byLower.set(k, { name, n });
  }
  const canonical = new Set([...byLower.values()].map((v) => v.name));

  const goodRows = [];
  const suspect = [];
  for (const r of candidates) {
    if (canonical.has(r.service)) goodRows.push(r);
    else suspect.push(r);
  }

  // Profile each canonical service (median requests & p95) to say what a suspect row resembles.
  const profile = profileServices(goodRows);
  for (const r of suspect) {
    const like = closestService(r, profile);
    const occupied = goodRows.some((g) => g.service === like && g.date === r.date);
    add(
      'mislabeled',
      `"${r.service}" on ${r.date} quarantined: name only differs in case from ` +
        `"${byLower.get(r.service.toLowerCase()).name}", but its volume/latency look like ${like}` +
        (occupied ? '' : ` (which has no row that day)`) + '. Excluded rather than guessed.',
      r
    );
  }

  // Same service+day appearing twice with different values.
  const byKey = new Map();
  const rows = [];
  for (const r of goodRows) {
    const k = `${r.service}|${r.date}`;
    if (byKey.has(k)) {
      add('conflict', `${r.service} has two different rows on ${r.date}; kept the first`, r);
      continue;
    }
    byKey.set(k, true);

    const out = {
      date: r.date,
      service: r.service,
      region: typeof r.region === 'string' ? r.region : null,
      requests: r.requests,
      errors: r.errors,
      p95_ms: r.p95_ms,
      cost_usd: r.cost_usd,
    };
    if (!isNonNegNumber(r.p95_ms)) {
      add('missing_value', `${r.service} on ${r.date}: p95 latency missing; excluded from latency stats`, r);
      out.p95_ms = null;
    }
    if (!isNonNegNumber(r.cost_usd)) {
      add('bad_value', `${r.service} on ${r.date}: cost ${JSON.stringify(r.cost_usd)} is not a valid amount; excluded from cost totals`, r);
      out.cost_usd = null;
    }
    rows.push(out);
  }

  rows.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.service.localeCompare(b.service)));

  const services = [...new Set(rows.map((r) => r.service))].sort();
  const dates = allDates(rows);
  for (const s of services) {
    const have = new Set(rows.filter((r) => r.service === s).map((r) => r.date));
    for (const d of dates) if (!have.has(d)) add('gap', `${s} has no data for ${d}`, null);
  }

  return { rows, issues, services, dates };
}

function allDates(rows) {
  if (!rows.length) return [];
  const sorted = rows.map((r) => r.date).sort();
  const out = [];
  const end = new Date(sorted[sorted.length - 1] + 'T00:00:00Z');
  for (let d = new Date(sorted[0] + 'T00:00:00Z'); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

function median(nums) {
  const a = nums.filter((n) => n != null).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

function profileServices(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.service)) by.set(r.service, []);
    by.get(r.service).push(r);
  }
  const out = [];
  for (const [service, rs] of by) {
    out.push({ service, requests: median(rs.map((r) => r.requests)), p95: median(rs.map((r) => r.p95_ms)) });
  }
  return out;
}

// Distance in log space so 10x differences in volume matter more than +-20ms.
function closestService(row, profile) {
  let best = null;
  let bestD = Infinity;
  for (const p of profile) {
    let d = Math.abs(Math.log((row.requests + 1) / (p.requests + 1)));
    if (row.p95_ms != null && p.p95 != null) d += Math.abs(Math.log((row.p95_ms + 1) / (p.p95 + 1)));
    if (d < bestD) { bestD = d; best = p.service; }
  }
  return best;
}

module.exports = { clean, median, allDates };
