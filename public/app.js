// Dashboard client. No framework: fetch the summary for the current filters and render it.
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const els = {
    service: $('f-service'), from: $('f-from'), to: $('f-to'), q: $('f-q'), reset: $('f-reset'),
    subtitle: $('subtitle'), attention: $('attention'), kpis: $('kpis'), windowNote: $('window-note'),
    tbody: document.querySelector('#svc-table tbody'), detailTitle: $('detail-title'), charts: $('charts'),
    dqList: $('dq-list'), dqCount: $('dq-count'), tooltip: $('tooltip'),
  };

  let meta = null;      // { services, from, to }
  let focus = null;     // service shown in the detail charts when "All services" is selected

  // ---------- formatting ----------
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pct = (x, d = 2) => (x == null ? '–' : (x * 100).toFixed(d) + '%');
  const ms = (x) => (x == null ? '–' : Math.round(x).toLocaleString() + ' ms');
  const usd = (x) => (x == null ? '–' : '$' + x.toLocaleString(undefined, { maximumFractionDigits: 0 }));
  const num = (x) => (x == null ? '–' : x >= 1e6 ? (x / 1e6).toFixed(2) + 'M' : x >= 1e3 ? (x / 1e3).toFixed(1) + 'k' : String(Math.round(x)));
  const day = (iso) => new Date(iso + 'T00:00:00Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const perDay = (agg, key) => (agg && agg.days ? agg[key] / agg.days : null);

  // Change vs prior window. For error rate / latency / spend, "up" is bad.
  function delta(cur, prev, kind) {
    if (cur == null || prev == null || prev === 0) return '<span class="muted">no baseline</span>';
    const r = cur / prev - 1;
    const arrow = r > 0.005 ? '▲' : r < -0.005 ? '▼' : '■';
    const big = Math.abs(r) >= 0.15;
    let cls = '';
    if (big && kind === 'bad') cls = r > 0 ? 'delta-bad' : 'delta-good';
    return `<span class="${cls}">${arrow} ${(r * 100).toFixed(0)}%</span>`;
  }

  const STATUS = {
    critical: { icon: '!', label: 'Getting worse' },
    warning: { icon: '!', label: 'Watch closely' },
    watch: { icon: '$', label: 'Spend up' },
    ok: { icon: '✓', label: 'Stable' },
  };
  const statusChip = (s) => `<span class="status ${s}"><span class="dot" aria-hidden="true">${STATUS[s].icon}</span>${STATUS[s].label}</span>`;

  // ---------- state <-> URL ----------
  function readFilters() {
    return { service: els.service.value, from: els.from.value, to: els.to.value, q: els.q.value.trim() };
  }
  function toQuery(f) {
    const p = new URLSearchParams();
    if (f.service) p.set('service', f.service);
    if (f.from) p.set('from', f.from);
    if (f.to) p.set('to', f.to);
    if (f.q) p.set('q', f.q);
    return p.toString();
  }
  function applyUrl() {
    const p = new URLSearchParams(location.search);
    els.service.value = meta.services.includes(p.get('service')) ? p.get('service') : '';
    els.from.value = p.get('from') || meta.from;
    els.to.value = p.get('to') || meta.to;
    els.q.value = p.get('q') || '';
  }

  async function getJSON(url) {
    const res = await fetch(url);
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || res.statusText);
    return body;
  }

  // ---------- render ----------
  async function refresh() {
    const f = readFilters();
    const qs = toQuery(f);
    history.replaceState(null, '', qs ? '?' + qs : location.pathname);
    let data;
    try {
      data = await getJSON('/api/summary?' + qs);
    } catch (err) {
      els.attention.innerHTML = `<div class="alert"><div><strong>Couldn't load data</strong><div>${esc(err.message)}</div></div></div>`;
      return;
    }
    const w = data.window;
    els.subtitle.textContent = data.dates.length
      ? `${day(data.dates[0])} – ${day(data.dates[data.dates.length - 1])}, ${data.services.length} service${data.services.length === 1 ? '' : 's'}`
      : 'No data for these filters';
    els.windowNote.textContent = w.lastTo
      ? `Figures = last 7 days (${day(w.lastFrom)}–${day(w.lastTo)}); change vs the 7 days before. Sorted worst first. Click a row for detail.`
      : '';

    renderAttention(data);
    renderKpis(data);
    renderTable(data);
    renderDetail(data);
  }

  function renderAttention(data) {
    if (!data.services.length) { els.attention.innerHTML = ''; return; }
    if (!data.attention.length) {
      els.attention.innerHTML = `<div class="alert ok"><div><strong>Nothing needs attention.</strong> No service's error rate or latency rose meaningfully in the last 7 days.</div></div>`;
      return;
    }
    els.attention.innerHTML = data.attention.map((a) => `
      <div class="alert ${a.status === 'critical' ? '' : 'warning'}">
        <div>
          <strong><span class="status ${a.status}"><span class="dot" aria-hidden="true">!</span></span> ${esc(a.service)} is getting worse</strong>
          <ul>${a.reasons.map((r) => `<li>${esc(r.text)} (last 7 days vs 7 before)${r.since ? `, elevated every day since <b>${day(r.since)}</b>` : ''}</li>`).join('')}</ul>
        </div>
        <button type="button" class="ghost" data-focus="${esc(a.service)}">Show trend</button>
      </div>`).join('');
    els.attention.querySelectorAll('[data-focus]').forEach((b) => b.addEventListener('click', () => {
      focus = b.dataset.focus; refresh().then(() => $('detail').scrollIntoView({ behavior: 'smooth' }));
    }));
  }

  function renderKpis(data) {
    const { last7: l, prior7: p } = data.totals;
    const n = data.services.length;
    const tiles = [
      {
        label: 'Services needing attention',
        value: `${data.attention.length} <span class="hint">of ${n}</span>`,
        delta: data.attention.length ? esc(data.attention.map((a) => a.service).join(', ')) : 'All stable',
      },
      { label: 'Error rate, last 7 days', value: pct(l.errorRate), delta: `${delta(l.errorRate, p.errorRate, 'bad')} vs ${pct(p.errorRate)} the week before` },
      { label: 'Requests / day, last 7 days', value: num(perDay(l, 'requests')), delta: `${delta(perDay(l, 'requests'), perDay(p, 'requests'), 'neutral')} vs ${num(perDay(p, 'requests'))}` },
      {
        label: 'Spend / day, last 7 days',
        value: usd(sumCostPerDay(data, 'last7')),
        delta: `${delta(sumCostPerDay(data, 'last7'), sumCostPerDay(data, 'prior7'), 'bad')} vs ${usd(sumCostPerDay(data, 'prior7'))}`,
      },
    ];
    els.kpis.innerHTML = tiles.map((t) => `<div class="kpi"><div class="label">${t.label}</div><div class="value">${t.value}</div><div class="delta">${t.delta}</div></div>`).join('');
  }

  // Fleet spend per day = sum of each service's average daily spend, so one missing
  // or invalid cost day doesn't read as a drop in spend.
  function sumCostPerDay(data, key) {
    const vals = data.services.map((s) => s[key].costPerDay).filter((v) => v != null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  }

  function renderTable(data) {
    if (!data.services.length) {
      els.tbody.innerHTML = `<tr><td colspan="8" class="empty">No services match these filters.</td></tr>`;
      return;
    }
    const selected = els.service.value || detailService(data);
    els.tbody.innerHTML = data.services.map((s) => `
      <tr data-service="${esc(s.service)}" class="${s.service === selected ? 'selected' : ''}" tabindex="0">
        <td><b>${esc(s.service)}</b><span class="muted">${esc(s.region || '')}</span></td>
        <td>${statusChip(s.status)}</td>
        <td class="num">${num(perDay(s.last7, 'requests'))}<span class="muted">${delta(perDay(s.last7, 'requests'), perDay(s.prior7, 'requests'), 'neutral')}</span></td>
        <td class="num">${pct(s.last7.errorRate)}<span class="muted">${delta(s.last7.errorRate, s.prior7.errorRate, 'bad')}</span></td>
        <td>${spark(s.daily, 'errorRate', data.window, (v) => pct(v))}</td>
        <td class="num">${ms(s.last7.p95)}<span class="muted">${delta(s.last7.p95, s.prior7.p95, 'bad')}</span></td>
        <td>${spark(s.daily, 'p95', data.window, ms)}</td>
        <td class="num">${usd(s.last7.costPerDay)}<span class="muted">${delta(s.last7.costPerDay, s.prior7.costPerDay, 'bad')}</span></td>
      </tr>`).join('');
    els.tbody.querySelectorAll('tr[data-service]').forEach((tr) => {
      const pick = () => { focus = tr.dataset.service; refresh(); };
      tr.addEventListener('click', pick);
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
    });
  }

  function detailService(data) {
    if (els.service.value) return els.service.value;
    if (focus && data.services.some((s) => s.service === focus)) return focus;
    return data.services[0] && data.services[0].service; // worst first
  }

  function renderDetail(data) {
    const name = detailService(data);
    const s = data.services.find((x) => x.service === name);
    if (!s) { els.detailTitle.textContent = 'Detail'; els.charts.innerHTML = '<p class="empty">No data.</p>'; return; }
    const why = !els.service.value && !focus ? ' (worst first)' : '';
    els.detailTitle.textContent = `${s.service} — daily trend${why}`;
    els.charts.innerHTML = '';
    [
      ['Error rate', 'errorRate', (v) => pct(v)],
      ['p95 latency', 'p95', ms],
      ['Requests', 'requests', num],
      ['Spend', 'cost', (v) => (v == null ? '–' : '$' + v.toFixed(2))],
    ].forEach(([title, key, fmt]) => els.charts.appendChild(lineChart(title, s.daily, key, fmt, data.window)));
  }

  // ---------- charts (plain SVG) ----------
  const NS = 'http://www.w3.org/2000/svg';

  function niceMax(v) {
    if (!v) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    const n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
  }

  // Path that breaks at missing values instead of drawing through them.
  function pathFor(points) {
    let d = '', pen = false;
    for (const pt of points) {
      if (pt.y == null) { pen = false; continue; }
      d += (pen ? 'L' : 'M') + pt.x.toFixed(1) + ',' + pt.y.toFixed(1);
      pen = true;
    }
    return d;
  }

  function spark(daily, key, w, fmt) {
    const W = 120, H = 28;
    const vals = daily.map((d) => d[key]);
    const max = Math.max(...vals.filter((v) => v != null), 0) || 1;
    const x = (i) => (daily.length < 2 ? W / 2 : (i / (daily.length - 1)) * W);
    const pts = vals.map((v, i) => ({ x: x(i), y: v == null ? null : H - 2 - (v / max) * (H - 4) }));
    const bi = daily.findIndex((d) => d.date >= w.lastFrom);
    const band = bi >= 0 ? `<rect class="band" x="${x(bi)}" y="0" width="${W - x(bi)}" height="${H}"/>` : '';
    const latest = [...vals].reverse().find((v) => v != null);
    return `<svg class="spark" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${key} over the range, latest ${esc(fmt(latest))}">${band}<path class="line" d="${pathFor(pts)}"/></svg>`;
  }

  function lineChart(title, daily, key, fmt, w) {
    const wrap = document.createElement('div');
    wrap.className = 'chart';
    wrap.innerHTML = `<h3>${esc(title)}</h3>`;
    const W = 420, H = 180, m = { t: 8, r: 8, b: 22, l: 52 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const vals = daily.map((d) => d[key]);
    const max = niceMax(Math.max(...vals.filter((v) => v != null), 0));
    const x = (i) => m.l + (daily.length < 2 ? iw / 2 : (i / (daily.length - 1)) * iw);
    const y = (v) => m.t + ih - (v / max) * ih;

    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `${title} per day`);
    let html = '';
    const bi = daily.findIndex((d) => d.date >= w.lastFrom);
    if (bi >= 0) html += `<rect class="band" x="${x(bi)}" y="${m.t}" width="${m.l + iw - x(bi)}" height="${ih}"/>`;
    for (let k = 0; k <= 4; k++) {
      const v = (max * k) / 4, yy = y(v);
      html += `<line class="${k ? 'gridline' : 'baseline'}" x1="${m.l}" x2="${m.l + iw}" y1="${yy}" y2="${yy}"/>`;
      html += `<text class="tick" x="${m.l - 6}" y="${yy + 4}" text-anchor="end">${esc(fmt(v))}</text>`;
    }
    const tickEvery = Math.max(1, Math.round(daily.length / 5));
    daily.forEach((d, i) => {
      if (i % tickEvery === 0 || i === daily.length - 1) {
        html += `<text class="tick" x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(day(d.date))}</text>`;
      }
    });
    const pts = vals.map((v, i) => ({ x: x(i), y: v == null ? null : y(v) }));
    html += `<path class="line" d="${pathFor(pts)}"/>`;
    html += `<line class="cross" id="cross" x1="0" x2="0" y1="${m.t}" y2="${m.t + ih}" visibility="hidden"/>`;
    html += `<circle class="pt" r="4" visibility="hidden"/>`;
    html += `<rect x="${m.l}" y="0" width="${iw}" height="${H}" fill="transparent" class="hit"/>`;
    svg.innerHTML = html;
    wrap.appendChild(svg);

    const cross = svg.querySelector('.cross'), dot = svg.querySelector('.pt'), hit = svg.querySelector('.hit');
    const hide = () => { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); els.tooltip.hidden = true; };
    hit.addEventListener('mousemove', (e) => {
      const r = svg.getBoundingClientRect();
      const sx = ((e.clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(daily.length - 1, Math.round(((sx - m.l) / iw) * (daily.length - 1))));
      const v = vals[i];
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
      if (v != null) { dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(v)); dot.setAttribute('visibility', 'visible'); }
      else dot.setAttribute('visibility', 'hidden');
      els.tooltip.innerHTML = `<b>${esc(day(daily[i].date))}</b><br>${esc(title)}: ${v == null ? 'no data' : esc(fmt(v))}`;
      els.tooltip.hidden = false;
      els.tooltip.style.left = Math.min(window.innerWidth - 160, e.clientX + 12) + 'px';
      els.tooltip.style.top = e.clientY + 12 + 'px';
    });
    hit.addEventListener('mouseleave', hide);
    return wrap;
  }

  async function renderDataQuality() {
    try {
      const { issues, rowsKept } = await getJSON('/api/data-quality');
      els.dqCount.textContent = `${issues.length} note${issues.length === 1 ? '' : 's'} · ${rowsKept} rows used`;
      els.dqList.innerHTML = issues.map((i) => `<li><span class="tag">${esc(i.type.replace('_', ' '))}</span>${esc(i.detail)}</li>`).join('');
    } catch (err) {
      els.dqCount.textContent = 'unavailable';
    }
  }

  // ---------- wiring ----------
  let qTimer = null;
  async function init() {
    meta = await getJSON('/api/services');
    els.service.insertAdjacentHTML('beforeend', meta.services.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join(''));
    for (const el of [els.from, els.to]) { el.min = meta.from; el.max = meta.to; }
    applyUrl();
    els.service.addEventListener('change', () => { focus = null; refresh(); });
    els.from.addEventListener('change', refresh);
    els.to.addEventListener('change', refresh);
    els.q.addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(refresh, 200); });
    els.reset.addEventListener('click', () => {
      els.service.value = ''; els.from.value = meta.from; els.to.value = meta.to; els.q.value = ''; focus = null; refresh();
    });
    await Promise.all([refresh(), renderDataQuality()]);
  }
  init().catch((err) => { els.subtitle.textContent = 'Failed to load: ' + err.message; });
})();
