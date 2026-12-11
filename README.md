# Service health: a morning dashboard

An operations lead has 30 days of usage data for 8 services and ten minutes each morning.
This is the page they open first. It answers three questions in order:

1. **Is anything getting worse?** A banner at the top names any service whose error rate or
   latency has risen, by how much, and the day it started. With this data: *search*. Its error rate
   went from 0.84% to 2.70% and p95 from 264 ms to 1,102 ms. Both have been elevated every day since Oct 21.
2. **How is the whole fleet doing?** Four numbers, each compared with the week before: services needing
   attention, error rate, requests per day, and spend per day.
3. **Where exactly?** A table of services, worst first, with 30-day sparklines. Click a row for
   daily charts of error rate, p95, requests and spend.

## Run it

Requires Node 18+. There are no dependencies, so you don't need `npm install`.

```
npm start        # http://localhost:3000   (PORT=xxxx to change)
npm test         # 15 tests: cleaning, metrics, API
```

## What's in it

| | |
|---|---|
| `src/clean.js` | Turns the raw JSON into trusted rows and records every change it makes |
| `src/metrics.js` | Aggregation, last 7 days vs previous 7, "getting worse" rules, onset date |
| `src/server.js` | Plain `http` server: JSON API and static page |
| `public/` | The page. Vanilla JS, hand-drawn SVG charts, light and dark mode |
| `test/` | `node:test` tests |

API (all `GET`; filters are `service=a,b`, `from=YYYY-MM-DD`, `to=YYYY-MM-DD`, `q=text`):

- `/api/services`: service list and date span
- `/api/summary?…`: everything the page renders
- `/api/usage?…`: cleaned rows
- `/api/data-quality`: what cleaning did

Bad filter values (unknown service, malformed date, `from` after `to`) return `400`.

Filters: service, date range and search (matches service or region). They are kept in the URL, so a filtered view can be shared as a link.

## Rough edges I found and what I did

The dashboard lists all of these at the bottom of the page under **Data quality notes**.

| Issue | What I did | Why |
|---|---|---|
| Exact duplicate row (payments-api, Oct 12) | Dropped | Otherwise that day's traffic is counted twice |
| `"Payments-API"` on Oct 19 (a casing variant) | **Quarantined, not merged.** | The easy fix is to lowercase it into payments-api. But the row has 588k requests at 46 ms, about 6× payments-api's normal volume, and it matches web-gateway's profile. web-gateway also has no row that day. It is most likely web-gateway's row with the wrong label. Merging it would put a fake spike into payments-api, so I left it out and the notes say what it probably is. |
| web-gateway missing Oct 19 | Shown as a gap in the charts; noted | Follows from the row above |
| `p95_ms: null` (media-resize Oct 5, auth-api Oct 15) | Kept the row; latency for that day is excluded | Treating it as 0 ms would make latency look better than it was |
| `cost_usd: -130.28` (search Oct 9) | Kept the row; cost for that day is excluded | It looks like a sign flip, but I don't guess money values |

Choices about how the numbers are calculated, made because of this data:

- **Compare the last 7 days with the 7 before**, not today with yesterday. Traffic drops about 40% every
  weekend, so a day-over-day comparison would raise a false alarm every Saturday.
- **Error rate = total errors ÷ total requests**, not an average of daily rates.
- **p95 can't be added up across days.** "Typical p95" is the median of the daily p95 values. This is
  labeled; it is not a true 7-day p95.
- **Spend is compared per day using only days with a valid cost.** Otherwise web-gateway's missing day would make its spend look 23% higher this week.

"Getting worse" means the error rate is at least 1.5× the prior week (and up by at least 0.1
percentage points), or p95 is at least 1.3× the prior week. One of those makes the status "Watch closely"; both make it "Getting worse". A spend
rise of 25% or more is shown separately as "Spend up". The thresholds are in `RULES` in `src/metrics.js`.

## Checking my own work

- Tests run against small inputs written for each case and against the real file. The real-file tests check that cleaning
  catches exactly the issues above, that payments-api keeps 30 normal rows, that only *search* is flagged with
  an onset of Oct 21, and that the first two weeks alone flag nothing.
- I checked in a browser that the filters, the gaps in the charts, the hover tooltips, the "Show trend" button and the
  400 responses all work.

## What I'd change next

- **Decide what to do with suspect rows, and who decides.** The quarantined "Payments-API" row is a judgment
  call. In a real system I'd fix it where the data comes from, or give someone a way to move it to
  web-gateway with a record of who did it, rather than leave it in cleaning code.
- **Smarter detection.** The fixed thresholds work on this data, but they would be noisy for small services.
  I'd compare each service against its own normal day-to-day variation, and alert when two days in a row are out of range.
- **Real percentiles.** I'd store latency histograms so a 7-day p95 can be computed properly.
- Cost per 1M requests, a view by region, and a test of the page in a real browser.

## Notes

This was built with Claude Code. The brief suggested Codex.
