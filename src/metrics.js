// Turns cleaned rows into the numbers the page shows.
'use strict';

const { median, allDates } = require('./clean');

const WINDOW_DAYS = 7;

// Thresholds for "getting worse". Compare the last 7 days of the range with the 7 before,
// so weekday/weekend swings cancel out (traffic drops ~40% every weekend in this data).
const RULES = {
  errorRateRatio: 1.5,    // last-7 error rate at least 1.5x prior-7...
  errorRateMinDelta: 0.001, // ...and up by at least 0.1 percentage points
  p95Ratio: 1.3,          // typical p95 latency up 30%+
  costRatio: 1.25,        // spend up 25%+ (informational)
};

function shiftDate(iso, days) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function filterRows(rows, { services, from, to, q } = {}) {
  const set = services && services.length ? new Set(services) : null;
  const needle = q ? String(q).trim().toLowerCase() : '';
  return rows.filter(
    (r) =>
      (!set || set.has(r.service)) &&
      (!from || r.date >= from) &&
      (!to || r.date <= to) &&
      (!needle || r.service.toLowerCase().includes(needle) || (r.region || '').toLowerCase().includes(needle))
  );
}

function aggregate(rows) {
  let requests = 0, errors = 0, cost = 0, costDays = 0;
  for (const r of rows) {
    requests += r.requests;
    errors += r.errors;
    if (r.cost_usd != null) { cost += r.cost_usd; costDays++; }
  }
  return {
    days: rows.length,
    requests,
    errors,
    // Error rate is total errors / total requests, not an average of daily rates.
    errorRate: requests ? errors / requests : null,
    // Percentiles can't be summed; "typical p95" is the median of the daily p95 values.
    p95: median(rows.map((r) => r.p95_ms)),
    cost: costDays ? cost : null,
    // Average spend per day with a valid cost, so a missing day doesn't look like a saving.
    costPerDay: costDays ? cost / costDays : null,
    costMissingDays: rows.length - costDays,
  };
}

function ratio(a, b) {
  return a != null && b != null && b > 0 ? a / b : null;
}

function assess(last, prior) {
  const reasons = [];
  const er = ratio(last.errorRate, prior.errorRate);
  if (er != null && er >= RULES.errorRateRatio && last.errorRate - prior.errorRate >= RULES.errorRateMinDelta) {
    reasons.push({ metric: 'errorRate', text: `error rate ${pct(prior.errorRate)} → ${pct(last.errorRate)}` });
  }
  const pr = ratio(last.p95, prior.p95);
  if (pr != null && pr >= RULES.p95Ratio) {
    reasons.push({ metric: 'p95', text: `p95 ${Math.round(prior.p95)} ms → ${Math.round(last.p95)} ms` });
  }
  const cr = ratio(last.costPerDay, prior.costPerDay);
  if (cr != null && cr >= RULES.costRatio) {
    reasons.push({ metric: 'cost', text: `spend $${prior.costPerDay.toFixed(0)}/day → $${last.costPerDay.toFixed(0)}/day` });
  }
  const health = reasons.filter((r) => r.metric !== 'cost').length;
  const status = health >= 2 ? 'critical' : health === 1 ? 'warning' : reasons.length ? 'watch' : 'ok';
  return { status, reasons };
}

/**
 * When did a worsening start? Baseline = median of the first `baselineDays` daily values.
 * Onset = earliest day from which every later day (ignoring missing values) sits above
 * baseline * ratio. Returns null if the series isn't currently elevated.
 */
function onset(daily, key, ratioThreshold, baselineDays = 14) {
  const vals = daily.filter((d) => d[key] != null);
  if (vals.length < baselineDays + 1) return null;
  const base = median(vals.slice(0, baselineDays).map((d) => d[key]));
  if (!base) return null;
  let start = null;
  for (let i = vals.length - 1; i >= baselineDays; i--) {
    if (vals[i][key] >= base * ratioThreshold) start = vals[i].date;
    else break;
  }
  return start;
}

function pct(x) {
  return x == null ? '–' : (x * 100).toFixed(2) + '%';
}

/**
 * Build the dashboard payload for a filter selection.
 * The comparison window is always the last 7 days of the selected range vs the 7 before it
 * (those may fall before `from`, so a short range still gets a fair baseline).
 */
function summarize(rows, filters = {}) {
  const scoped = filterRows(rows, { services: filters.services, q: filters.q });
  const inRange = filterRows(scoped, { from: filters.from, to: filters.to });
  const dates = allDates(inRange);
  const end = dates.length ? dates[dates.length - 1] : null; // last day with data in the range

  const lastFrom = end ? shiftDate(end, -(WINDOW_DAYS - 1)) : null;
  const priorTo = end ? shiftDate(end, -WINDOW_DAYS) : null;
  const priorFrom = end ? shiftDate(end, -(2 * WINDOW_DAYS - 1)) : null;

  const serviceNames = [...new Set(inRange.map((r) => r.service))].sort();
  const services = serviceNames.map((service) => {
    const all = inRange.filter((r) => r.service === service);
    const svcScoped = scoped.filter((r) => r.service === service);
    const last = aggregate(filterRows(svcScoped, { from: lastFrom, to: end }));
    const prior = aggregate(filterRows(svcScoped, { from: priorFrom, to: priorTo }));
    const byDate = new Map(all.map((r) => [r.date, r]));
    const daily = dates.map((d) => {
      const r = byDate.get(d);
      return r
        ? { date: d, requests: r.requests, errorRate: r.requests ? r.errors / r.requests : null, p95: r.p95_ms, cost: r.cost_usd }
        : { date: d, requests: null, errorRate: null, p95: null, cost: null };
    });
    const verdict = assess(last, prior);
    for (const reason of verdict.reasons) {
      if (reason.metric === 'errorRate') reason.since = onset(daily, 'errorRate', RULES.errorRateRatio);
      if (reason.metric === 'p95') reason.since = onset(daily, 'p95', RULES.p95Ratio);
    }
    return {
      service,
      region: all[0] ? all[0].region : null,
      range: aggregate(all),
      last7: last,
      prior7: prior,
      ...verdict,
      daily,
    };
  });

  const order = { critical: 0, warning: 1, watch: 2, ok: 3 };
  services.sort((a, b) => order[a.status] - order[b.status] || a.service.localeCompare(b.service));

  const last = aggregate(filterRows(scoped, { from: lastFrom, to: end }));
  const prior = aggregate(filterRows(scoped, { from: priorFrom, to: priorTo }));

  return {
    filters: { services: filters.services || [], from: filters.from || null, to: filters.to || null, q: filters.q || '' },
    window: { lastFrom, lastTo: end, priorFrom, priorTo, days: WINDOW_DAYS },
    dates,
    totals: { range: aggregate(inRange), last7: last, prior7: prior },
    attention: services.filter((s) => s.status === 'critical' || s.status === 'warning').map((s) => ({ service: s.service, status: s.status, reasons: s.reasons })),
    services,
    rules: RULES,
  };
}

module.exports = { summarize, filterRows, aggregate, assess, onset, RULES };
