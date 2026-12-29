# Data budget: staying inside the D1 Free plan

> **24 Dec 2026:** the store is back on D1 after a short time on PostgreSQL ([D1.md](D1.md)). Since then a product's sizes and photos live inside the `products` row (JSON), a customer's addresses, pets, consents, tags and groups inside the `customers` row, and product photos are files on GitHub ([IMAGES.md](IMAGES.md)). The sections "Reads on the current design" and "Measured on the copied data" below describe this design; the older measurements further down are from 22 Dec 2026.

## The limits that matter
Source: [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) (page dated 23 Dec 2026) and [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/), read 24 Dec 2026.

| Limit (Free) | Value | What happens at the limit |
|---|---|---|
| **Size of one database** | **500 MB** | Inserts fail until data is deleted. New orders cannot be saved. |
| Storage across the account | 5 GB | Dev, staging and production databases all count toward it. |
| Rows read | 5,000,000 per day | Queries are refused until 00:00 UTC (05:30 IST). |
| Rows written | 100,000 per day | Same as above. Every index entry that changes also counts as a row written. |
| Queries per Worker invocation | 1,000 | A `batch()` counts as one query. |
| Bound parameters per query | 100 | `lib/db.ts` writes whole numbers into the SQL, and writes every value in when more than 100 would stay bound. |
| One row, string or BLOB | 2 MB | Why prescriptions are capped at 1.8 MB and `stored_files` at 1.9 MB. |
| One SQL statement | 100 KB | |

Daily limits reset at 00:00 UTC (05:30 IST). The 5 GB figure is the account total, not the size of one database. Production can use at most **500 MB**. The daily read and write quotas usually run out before the size does, if queries scan whole tables. Both are watched below.

## Measured on the copied data (24 Dec 2026)
The PostgreSQL data (2,000 products with 2,000 sizes and 3,132 photo links, 29 customers, 316 audit entries, 0 orders) copied into D1 takes **12 MB** in total, tables and indexes. The same data took 41 MB in PostgreSQL. A product row averages about 3.2 KB, mostly the description.

## Reads on the current design
Rows read per request, measured with `DB_LOG=1` on that data (`npm run dev:worker -- --var DB_LOG:1` prints them per request):

| Request | Rows read | Why |
|---|---|---|
| Product page | 61 | Product by slug, then 8 related cards chosen through `idx_products_related_cat` / `_pet` |
| Listing, 24 cards (popular, newest, price, name) | 175–200 | The page follows an index; card details (cheapest pack, few left) are worked out only for the cards shown |
| Listing in one category | ~335 | |
| Home page shelves (48 cards) | 345–435 each | |
| Cart quote | ~23 | Variants are found by id: the product is `variant_id / 1000`, one row |
| Search (`q=…`) | up to ~2,000 | `LIKE '%…%'` reads every published product until the page is full. If search gets heavy, add an FTS5 index. |
| Facets (brand / pet / price filters) | ~4,000, then 0 for 5 minutes | One scan, kept in the Worker's memory |
| Admin dashboard | ~8,100 | Stock totals and warnings look at every size (product row + its JSON entry, twice) |
| Admin low-stock list / inventory report | ~4,000 / ~8,000 | Same reason |
| Admin categories list | ~2,200 | Counts products per category through an index |
| Most other admin reads | under 150 | |

At 5,000,000 reads a day this is roughly 80,000 product pages, or 600 dashboard opens, before anything else. Watch Cloudflare dashboard → D1 → Metrics once real traffic starts.

## Measured row sizes
Measured on the dev database: average bytes of data per row, read with `LENGTH()` over every column. On disk, SQLite adds per-row overhead, index entries and page slack. The estimates below assume **about 2× the data bytes**.

| Table | Data per row | Notes |
|---|---|---|
| outbox_jobs | 783 B → about 125 B once sent | The payload is cleared when the job is done (see below) |
| orders | 294 B | 8 indexes |
| audit_logs | 241 B | Append-only, about 7 entries per order |
| messages, reminders | 206 B | |
| customers | 133 B | |
| payments | 119 B | |
| consent_events | 108 B | Append-only |
| webhook_events | ~100 B (id only, no payload) | |
| order_items | 95 B | |
| order_events | 82 B | Append-only |
| campaign_recipients | 72 B | |
| inventory_movements | 57 B | |

## Growth estimate
These are **assumptions, not client data**: 2 items per order, 5 status changes, about 7 audit entries and 2 WhatsApp notifications per order.

| Per… | Kept permanently (on disk) | Rolling (auto-pruned) |
|---|---|---|
| Order | **≈ 7 KB**. Audit log is about half of it | ≈ 2 KB (sent jobs 60 days, webhook ids 30 days) |
| Campaign message | ≈ 0.6 KB | ≈ 0.8 KB |
| Customer (with address, consents) | ≈ 1.3 KB | — |
| Product with 3 variants | ≈ 1.5 KB | — |

| Scenario | Orders | Campaign messages | Growth per year | Reaches 500 MB in |
|---|---|---|---|---|
| Small | 30/day | 500/week | ≈ 95 MB | ~5 years |
| Medium | 100/day | 2,000/week | ≈ 330 MB | ~1.5 years |
| Busy | 300/day | 5,000/week | ≈ 920 MB | ~6 months |

**What to do:** watch the dashboard meter. Before about 60%, archive old audit logs and message history (see "Archiving" below).

## What is pruned automatically
The `housekeeping` step in `src/worker/services/housekeeping.ts` runs on the first cron run after midnight IST. It deletes at most 2,000 rows per table per run, and continues every 10 minutes if more are left. The whole step is one `batch()`, so it uses one of the 1,000 queries per invocation.

| Data | Kept for | Why it is safe to delete |
|---|---|---|
| Sent or cancelled outbox jobs | 60 days | The `messages` row keeps the text, status and cost |
| Failed, dead or ambiguous outbox jobs | 180 days | Kept longer for follow-up in *Message queue* |
| Webhook event ids | 30 days | Used only to drop duplicate deliveries; providers stop retrying long before |
| OTP codes | 2 days | |
| Staff and customer sessions | 7 days after expiry | |
| Idempotency keys | 7 days | |
| Daily usage counters | 7 days | |

When an outbox job is sent, its payload (rendered text and signed link, about 660 B) is replaced with `{}` in the same update, at no extra write.

**Not deleted automatically:** orders, invoices, payments, refunds, consent events, audit logs, prescriptions, message history and campaign results. These are business or legal records. Their retention periods must come from the owner's advisor (docs/COMPLIANCE.md).

## Monitoring
- The size from D1's own metadata (`meta.size_after`) is in the `get_storage_usage` op below (level `warning` at 60%, `critical` at 80%), and the daily housekeeping logs a warning from 60%. The admin dashboard shows a notice only from 60%.
- MCP/admin op **`get_storage_usage`** returns size, approximate row counts (`MAX(id)`, so one read per table instead of `COUNT(*)`) and the retention table.
- Above 60%, the daily housekeeping logs a warning. Set a Cloudflare notification on Workers errors or logs to get it by email.
- Daily limits (100,000 Worker requests, 5 million rows read, 100,000 rows written): `services/usage.ts` counts them and the dashboard shows a notice from 60%; the cron logs a warning from 60% and an error from 80%. The counts are in `get_storage_usage` → `daily`. They are a floor, not exact: each isolate adds up in memory and writes every 100 requests or 5 minutes, and other Workers on the same Cloudflare account are not seen. On a paid plan set the variable `USAGE_LIMITS=off`.
- Exact daily read and write usage: Cloudflare dashboard → D1 → database → Metrics.

## Rules for new code
1. **Every query on a growing table must use an index.** Check with `EXPLAIN QUERY PLAN`: `SCAN <table>` on orders, messages, audit_logs, campaign_recipients or reminders is a bug. D1 bills every row a scan touches.
2. **Index only what a frequent query needs.** Each index costs one extra row written per insert, and per update of the indexed column. Prefer partial indexes for "pending" or "unread" lists (`WHERE status = 'failed'`), so most rows never enter the index.
3. **No `COUNT(*)` over big tables on pages that load often.** Count a filtered, indexed subset, or use `MAX(id)` for an approximate total.
4. **No product photos in the database.** They go to GitHub (`src/worker/lib/github.ts`) and only the link is stored. Private files (prescriptions) go through `src/worker/lib/files.ts` into `stored_files`, written in the same batch as the row that points at them. Store JSON only when it is needed, and keep it short.
5. **Bound every background job.** Use `LIMIT`ed batches and continue on the next cron run.
6. **Big writes per day:** a campaign message costs about 35 rows written (recipient, job, message, three status updates, plus their indexes). The default daily send cap of 1,000 uses about a third of the 100,000 daily writes. Do not raise it above about 1,500 on the Free plan.
7. **Card columns after the page is chosen.** Anything worked out from `products.variants` (via `json_each`) belongs in the outer query of `cardQuery()` in `services/catalog.ts`, never in a query that sorts every match first: each JSON entry opened counts as a row read.

## What changed in migration 0004
- Dropped a duplicate index on `audit_logs.created_at`. It cost one wasted write per audit entry.
- Added indexes that remove full-table scans from frequent paths:

| Index | Removes a scan from |
|---|---|
| `campaign_recipients(message_id)` | Every WhatsApp status webhook. A 2,000-recipient campaign produces about 6,000 webhooks. Without it, each one scanned every recipient ever stored, which is far over the 5M/day read quota. |
| `reminders(order_item_id)` | Creating a reminder for each delivered item |
| `whatsapp_conversations(customer_id)` | Inbox and customer pages |
| Partial indexes for rx-pending orders, COD outstanding, failed payments, unread conversations, sent reminders; `refunds(created_at)` | Dashboard counters, on every load |
| `discount_redemptions(order_id)` | Order detail and cancellation |

- Rewrote the dashboard reminder counts and the unread total so they use those indexes. A marketing opt-out now looks only at campaigns that are still sending.

Scans that remain are in rare actions: customer merge and erase, the Reports → customer metrics card, and the pruning queries (once a day).

## Archiving (when the meter passes about 60%)
After the advisor sets retention periods:
1. Export rows older than the cut-off from `audit_logs`, `messages`, `order_events` and `campaign_recipients` to encrypted off-site storage as gzipped NDJSON, one file per month. Use `scripts/backup-d1.mjs` as the starting point.
2. Verify the file, then delete the exported rows in batches. `audit_logs` is append-only by trigger: the delete runs in a reviewed migration that drops the trigger, deletes, and re-creates it, and it is itself audited.
3. Order, payment and refund rows stay as long as tax law requires. They are small (about 1.5 KB per order without the audit log).
