# Cloudflare Free-plan limits

Read from Cloudflare's official docs on **22 Dec 2026**. The date after each source is the page's last-modified date. Re-check before launch, because these pages change.

> **Correction to the brief.** The project brief assumed a Worker size limit of "about 3 MB compressed" on Free. The current limits page says **64 MiB uncompressed on Free and Paid**, and: *"There is no compressed size limit. Only the uncompressed bundle size counts."* The OpenNext troubleshooting page says the same. We still report the gzip size in case the limit changes again.

## Workers
Source: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) (2026-12-22) and [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) (2026-12-21).

| Limit | Free | Paid |
|---|---|---|
| Requests | **100,000 per day per account**, reset 00:00 UTC. Error 1027 when exceeded | 10M/month included |
| CPU time per HTTP request | **10 ms** | default 30 s, up to 5 min |
| CPU time per Cron run | 10 ms | 30 s default |
| Worker size | 64 MiB uncompressed; no compressed limit | same |
| Startup time | 1 s (error 10021) | same |
| Memory per isolate | 128 MB | same |
| Subrequests per invocation | **50** (1,000 to internal services) | 10,000 |
| Simultaneous outgoing connections | 6 | 6 |
| Environment variables per Worker | 64 (5 KB each) | 128 |
| Workers per account | 100 | 500 |
| **Cron Triggers per account** | **5** | 1,000 |
| Static asset files per version | 20,000 (25 MiB each) | 100,000 |
| Cache API calls per request | 50 | 1,000 |

- Time spent waiting on network or database does not count toward CPU time. *Whether startup counts toward the 10 ms is not stated.*
- **Static asset requests are free and unlimited.** They only stay free if the Worker does not run first (`run_worker_first`). Over the Free request quota, requests that run the Worker get HTTP 429.
- Service bindings: *"Requests made from your Worker to another worker via a Service Binding do not incur additional request fees."* *Whether these calls count toward the Free 100,000/day cap or the 50-subrequest cap is not stated.*

## Durable Objects (needed only for OpenNext time-based ISR)
Source: [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/).

- Free plan: only SQLite-backed Durable Objects.
- Free quotas: 100,000 requests per day, 13,000 GB-s per day, 5M rows read per day, 100,000 rows written per day, 5 GB stored.

## D1
Sources: [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) (2026-11-30) and [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) (2026-10-30).

| Limit | Free |
|---|---|
| Rows read | **5,000,000 per day** |
| Rows written | **100,000 per day** |
| Storage | 5 GB per account |
| Max database size | **500 MB** |
| Databases per account | 10 (we need 3: dev, staging, production) |
| Queries per Worker invocation | **50** (a `batch()` counts as one) |
| Bound parameters per query | **100** |
| SQL statement length | 100 KB |
| Row, string or BLOB size | 2 MB |
| Time Travel (point-in-time restore) | 7 days |

When the daily read or write limit is reached, *"you will not be able to run queries against D1"* until 00:00 UTC. Queries are refused, not billed.

## R2 (product images; private bucket for prescriptions)
Source: [R2 pricing](https://developers.cloudflare.com/r2/pricing/) (2026-12-15).

| Limit | Free per month |
|---|---|
| Standard storage | 10 GB-month |
| Class A operations (writes, lists) | 1,000,000 |
| Class B operations (reads) | 10,000,000 |
| Egress | free |

- The Standard storage price changes on 2027-01-01. The free allowances do not change.
- *The docs do not say whether enabling R2 needs a payment method on file. Check this in the dashboard before enabling it (see OPEN_QUESTIONS.md).*

## OpenNext caching (ISR)
Source: [OpenNext Cloudflare caching](https://opennext.js.org/cloudflare/caching).

- **SSG only** uses the static-assets incremental cache. It needs no R2, queue or tag cache. Phase 0 uses this.
- **Time-based ISR** uses the R2 incremental cache (recommended) plus a Durable Object queue (SQLite DOs).
- **On-demand revalidation** (`revalidatePath` / `revalidateTag`) additionally needs a tag cache (D1 or Durable Objects). Purging the CDN needs a cache-purge API token.
- KV is not recommended, because it is eventually consistent.

## Cloudflare Access (admin sign-in with MFA)
Source: [Zero Trust plans](https://www.cloudflare.com/plans/zero-trust-services/).

- Free: **$0, 50 users**. Sign-in through identity providers (Google, GitHub, Microsoft and others) is included. MFA is enforced by the identity provider.
- *Not confirmed from the docs: one-time PIN, and whether a payment method is required. Check when setting up.*

## What this means for the design
- The real Free-plan bottlenecks are **100,000 Worker requests per day across the account** and **10 ms CPU per request**, not bundle size.
- Every Next.js page view runs the web Worker, even for prerendered pages. Its static files (`/_next/static/*`) are free asset hits. Each API call is another request.
- **One cron trigger** (out of 5) is enough for the outbox.
- D1: production can use **500 MB** (one database), not the 5 GB account total. The measured data budget, automatic pruning and query rules are in [../../docs/DATA_BUDGET.md](../../docs/DATA_BUDGET.md) and apply to the Drizzle schema too.
