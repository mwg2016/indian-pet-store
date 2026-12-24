# PostgreSQL migration (D1 → Aiven PostgreSQL)

> **History (24 Dec 2026):** the store moved to Cloudflare D1 the next day, and later that day the same code was made to run on both databases ([DATABASE_SWITCH.md](DATABASE_SWITCH.md)). This page describes the first PostgreSQL layout, for reference. Its tables are still in the `public` schema; the app now uses the schema `shop`. Its migrations are in `backups/old-postgres-layout-2026-12-24/`. The connection notes (Hyperdrive, one connection per invocation, connection budget) still apply.

The Worker now stores its data in PostgreSQL (Aiven, PostgreSQL 17, database `pet-care`) instead of
Cloudflare D1. This document covers how it connects, the database API the code uses, the SQL
conversion rules, how to run migrations and seed data, and what has been verified.

**Status (23 Dec 2026)**
- Done: connection layer (`src/worker/lib/db.ts`), helpers in `lib/context.ts`, schema `migrations-pg/0001–0004`
  (applied, plus the lead's `0005_dynamic_storefront`), seed, migrate/seed/dev scripts, housekeeping,
  settings cache, error mapping, unit and integration tests.
- Working on PostgreSQL: the storefront, checkout, the whole admin panel, WhatsApp, reminders, campaigns, MCP and the cron
  run. See [Conversion status](#conversion-status) for the test results.
- Files: product images and prescriptions are stored in PostgreSQL ([0007](#files-in-postgresql-0007)). Cloudflare R2 is not used.

## How the Worker connects

```
production / staging:  Worker ──(Hyperdrive binding HYPERDRIVE)──> Hyperdrive pool ──TLS──> Aiven PostgreSQL
local (wrangler dev):  Worker ──(local Hyperdrive emulation, plain TCP)──> wrangler (Node) ──TLS──> Aiven PostgreSQL
scripts (Node):        scripts/pg-*.mjs ──TLS──> Aiven PostgreSQL
```

- The Worker reads `env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL`.
- **The Worker cannot connect to Aiven directly.** workerd's `cloudflare:sockets` TLS checks certificates
  against public CAs only, and Aiven signs its servers with a CA of its own for each project. The handshake
  fails with `invalid peer certificate: UnknownIssuer`, and `ssl: { rejectUnauthorized: false }` does nothing there.
  Hyperdrive does the TLS to the database itself: in production that is Cloudflare's Hyperdrive service,
  and locally it is wrangler's emulation, which uses `rejectUnauthorized: false` for `sslmode=require`.
  The `DATABASE_URL` fallback only works in the Worker with a database whose certificate is publicly trusted.
- `npm run dev:worker` (`scripts/dev-worker.mjs`) sets
  `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` from `DATABASE_URL` in `.dev.vars` and starts
  `wrangler dev`. Plain `npx wrangler dev` fails at startup because the HYPERDRIVE binding then has no local
  connection string. Extra arguments are passed on, for example `npm run dev:worker -- --port 8788 --inspector-port 9239`.
- `compatibility_flags: ["nodejs_compat"]` is required by `pg`. Use `pg` ≥ 8.16.3; 8.23.1 is installed.

### One connection per invocation

`index.ts` wraps every `fetch` and `scheduled` call in `withDb(env, ctx, handler)`:

- `env.DB` is a fresh `Db` for that invocation. It is not a Cloudflare binding, so never keep it in module
  scope or reuse it across requests: workerd forbids I/O objects from another request.
- The connection opens lazily on the first query. A request answered from a cache, such as `/api/store/config`
  within the 5 s settings cache, opens no connection.
- `withDb` closes the connection with `ctx.waitUntil` once the handler **and** every `ctx.waitUntil()` task
  it started have finished. A query made after `close()` reconnects, and `withDb` closes it again.
- A single connection runs its queries one after another. `Promise.all([...queries])` is correct but does
  not run them in parallel, so where a path is hot, combine reads into one statement (scalar subqueries).
- Caches that must outlive a request key on `db.scope` ("hyperdrive" / "database_url"), not on the `Db`
  object. `services/settings.ts` does this.

## The database API (`src/worker/lib/db.ts`, helpers in `lib/context.ts`)

Service code keeps the D1-style API; only the SQL dialect changes.

| Call | Returns |
|---|---|
| `all<T>(db, sql, ...params)` | `T[]` |
| `first<T>(db, sql, ...params)` | `T \| null` |
| `run(db, sql, ...params)` | `DbResult` → `.meta.changes`, `.meta.last_row_id`, `.results` |
| `stmt(db, sql, ...params)` | `DbStatement` (for `batch`) |
| `batch(db, [stmt, …])` | `DbResult[]`, one per statement, **atomic** |
| `db.prepare(sql).bind(...).first() / .first("col") / .all() / .run() / .raw({columnNames})` | as D1 |
| `auditStmt(ctx, …)` / `audit(ctx, …)` | unchanged |

Types: `Db` replaces `D1Database`, `DbStatement` replaces `D1PreparedStatement`, `DbResult` replaces `D1Result`, and `DbMeta` replaces `D1Meta`.
`run`/`batch` map constraint errors to `AppError`, the same as before.

**Placeholders.** Write `?` as before. `?NNN` and `$N` also work. Placeholders inside `'strings'`,
`"identifiers"`, `$$dollar quotes$$` and comments are ignored. A wrong number of bound values throws, as D1 did.
Do not use PostgreSQL's jsonb `?`, `?|` or `?&` operators, because they would be read as placeholders. Use
`jsonb_exists(x, 'k')`, `jsonb_exists_any()` or `jsonb_exists_all()` instead.

**How values are sent.** Before sending, the adapter replaces each placeholder with an escaped, quoted literal
(`'42'`, `'it''s'`, `NULL`) and sends the statement over the simple query protocol. A quoted literal has no
type of its own, so PostgreSQL infers its type from context just as it does for a bound `$1`. Two consequences:
`? IS NULL` needs no cast, and a number compared with a TEXT column still works.
Value mapping: `null`/`undefined` → `NULL`; `true`/`false` → `'1'`/`'0'`, matching the schema's 0/1 flags;
numbers become their text, with `NaN`/`Infinity` → `NULL` as in SQLite; `bigint` becomes text; `Date` becomes ISO text;
`Uint8Array`/`ArrayBuffer` → `bytea`. Objects and arrays throw, as D1 did, so `JSON.stringify` them. Strings
containing a NUL character are rejected with a VALIDATION_ERROR.
Inlining exists for `batch()`: it lets a whole batch travel as **one message, one network round trip**.

**`batch()` is atomic.** The statements go out as a single multi-statement query, which PostgreSQL runs as one
implicit transaction. Either all of them commit, or, at the first error, PostgreSQL rolls everything back
before it answers. That leaves no aborted session and needs no ROLLBACK round trip, and no other query from the
same invocation can run between the statements. Later statements see the changes made by earlier ones.

**`meta.last_row_id`.** For an `INSERT INTO <table>` with an identity `id` column (the list is
`IDENTITY_ID_TABLES` in db.ts), the adapter appends `RETURNING id` and reports the id of the last inserted row.
It reports 0 when nothing was inserted, for example on `ON CONFLICT DO NOTHING`. On an upsert that updated an
existing row, it is that row's id. The auto-added RETURNING rows
are not put in `results`; if you write `RETURNING …` yourself, your rows are returned. An `INSERT` written
inside a `WITH …` gets nothing appended. When a migration adds a table with an identity `id`, add it to
`IDENTITY_ID_TABLES`; `tests/unit/db.test.ts` fails until you do.

**`meta.changes`** counts rows inserted, updated or deleted, and is 0 for SELECT.

**Result types (made to look like D1).** `int8`, for `BIGINT` columns and `COUNT(*)`, and `numeric`, for `SUM`
and `AVG`, come back as JS numbers. `bool` comes back as **1/0**, so `SELECT a > b AS x` and `EXISTS(...)` look like
SQLite's. `json`/`jsonb` come back as **text**, so `parseJson()` keeps working on `json_agg`/`json_build_object` output.
`date`, `timestamp` and `timestamptz` also come back as text, never as `Date`. CITEXT comes back as a string.

**Diagnostics.** `db.stats` holds `{ queries, batches, connectMs, queryMs }`. Run the Worker with `--var DB_LOG:1`
(e.g. `npm run dev:worker -- --var DB_LOG:1`) to log one line per request. `queryMs` adds up the time of each
query, including time spent waiting in the connection's queue.

## Schema conventions (`migrations-pg/`)

Converted file by file from `migrations/0001–0004`; app code depends on these choices:

- Every SQLite `INTEGER` is a **`BIGINT`**, because SQLite integers are 64-bit and some millipaise budgets exceed int4.
  `INTEGER PRIMARY KEY AUTOINCREMENT` became `BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`. BY DEFAULT
  allows explicit ids in seeds and imports, but then call `setval(pg_get_serial_sequence('t','id'), MAX(id))`;
  the seed does this.
- Timestamps stay **TEXT ISO-8601 UTC** in `Date.toISOString()` format (`2026-12-22T10:00:00.000Z`). Flags stay
  **BIGINT 0/1**, and JSON stays **TEXT**.
- `COLLATE NOCASE` columns became **CITEXT**, which makes `=`, UNIQUE and LIKE case-insensitive (extension `citext`). They are
  `users.email`, `customer_groups.name`, `saved_segments.name` and `discount_codes.code`. Variant SKUs (once
  `variants.sku`) are now unique ignoring case through the products trigger (see 0009).
- `IFNULL(variant_id, 0)` in the `uq_reminder_rules` index became `COALESCE(variant_id, 0)`. An `ON CONFLICT` target must use the
  same expression.
- The append-only triggers now use `raise_append_only()` in plpgsql, and audit_logs also blocks TRUNCATE.
- Helper SQL functions: `now_iso()` returns the transaction time as ISO text, and `to_iso(timestamptz)` formats any timestamp as ISO text.
- **Constraint names that `mapDbError` matches; keep them:** `variants_on_hand_nonneg`, `variants_reserved_nonneg`,
  `variants_reserved_le_on_hand` → OUT_OF_STOCK (since 0009 raised by the products trigger under these names); `discount_codes_usage_limit` → coupon CONFLICT;
  `order_events_seq_key` → "order was changed by someone else". Any other unique violation becomes
  `CONFLICT "Duplicate value (table.col)"`, and any other CHECK violation becomes VALIDATION_ERROR.
- The duplicate `idx_audit_logs_created` index from D1 0003 is simply not created.

## Tables merged in 0006

- `order_notes` is gone. Notes are rows in `order_events` (renamed from `order_status_history`) with `kind = 'note'`, `seq`, `from_status` and `to_status` NULL, and the author in `actor_label`. Write them with `orderNoteStmt()` (services/orders.ts). Status rows have `kind = 'status'` and keep `UNIQUE (order_id, seq)` as the optimistic lock; read them with `AND kind = 'status'`. The API still returns `history` and `notes` separately.
- `customer_tags` is gone. Tags are `customers.tags TEXT[]`, kept sorted, one entry per tag ignoring case, in the case first typed. Compare through `lower_tags(tags)`, which has a GIN index: `lower_tags(c.tags) @> ARRAY[lower(?)]` for one tag, `lower_tags(c.tags) && lower_tags(ARRAY[?,?]::text[])` for any of several. Write with `addTagsStmt()` and `removeTagsStmt()` (services/customers.ts). `SELECT *` returns `tags` as a JS array.

## Sizes and photos inside the product row (0009)

`variants` and `product_images` are gone. A product's sizes/packs are the JSON array `products.variants`, and its
photos are `products.images`. The API returns the same fields as before (`variants[]`, `images[]`).

- Variant fields: `id, sku, barcode, title, weight_grams, pack_size, mrp_paise, price_paise, stock_on_hand,
  stock_reserved, low_stock_threshold, is_active (1/0), sort_order, expiry_date, created_at, updated_at`. Image fields:
  `id, url, alt, label, file_key, sort_order, created_at`. Ids kept their old values; new ones come from
  `variant_id_seq` and `product_image_id_seq`. `order_items`, `inventory_movements`, `inventory_batches`,
  `reminder_rules` and `reminders` still name a variant by `variant_id` (no foreign key any more).
- **Use `src/worker/lib/variants.ts`**, not hand-written JSON SQL: `variantRows()` reads a product's sizes as rows
  (`FROM products p CROSS JOIN LATERAL ${variantRows()}` gives `v.id`, `v.sku`, …), `holdsVariant()` / `holdsSku()` find the
  product through the GIN indexes on `variant_ids(variants)` and `variant_skus(variants)`, `findVariant()` returns one
  size with its `product_id`, and `variantStockStmt()`, `variantPatchStmt()`, `variantAppendStmt()` change one size.
  A new size's id is `currval('variant_id_seq')` for later statements in the same batch.
- The trigger `products_json_check` runs on every write of `variants`, `images`, `name`, `brand` or `tags`. It refuses
  negative or over-reserved stock (the old constraint names, so OUT_OF_STOCK still works), a SKU another size already
  has (any case; `variants_sku_key`), duplicate ids and malformed entries (`products_json_shape`). It also recomputes
  `min_price_paise`, `in_stock`, `primary_image_url` and `search_text`, so no code refreshes them.
- Stock changes are `UPDATE products SET variants = variant_stock(variants, id, Δon_hand, Δreserved, ts)`: the row lock
  queues two orders for the same product, and the second one sees the first one's stock.
- `products.images[].file_key` points at `stored_files.key` for an upload, without a foreign key now.
- The tables as they were just before 0009 are saved in `backups/2026-12-24-before-product-json.json` (local, git-ignored).

## A customer's details inside the customer row (0010)

`addresses`, `pet_profiles`, `customer_consents` and `customer_group_members` are gone:

| Was | Now |
|---|---|
| `addresses` | `customers.addresses` JSONB array: `{id, label, name, phone_e164, line1, line2, landmark, city, state, pincode, is_default, created_at}`; new ids from `address_id_seq` |
| `pet_profiles` | `customers.pets` JSONB array: `{id, name, species, age_range, breed, birth_date, weight_grams, notes, created_at, updated_at}`; new ids from `pet_id_seq` |
| `customer_consents` | `customers.consents` JSONB object: `{"marketing": {"granted": 1, "event_id": 42, "updated_at": …}, …}` |
| `customer_group_members` | `customers.group_ids BIGINT[]` (GIN index): members of group 5 are `group_ids @> ARRAY[5]` |

- `consent_events` stays a table on purpose: it is the append-only evidence of every opt-in and opt-out (the trigger
  blocks edits), which is what you show if consent is ever questioned. `recordConsent()` appends the event and then
  sets `customers.consents` to point at it (`currval` of the event id, same batch).
- Also kept: `customer_sessions` and `otp_codes` (sign-in; an OTP exists before the customer does), `customer_groups`
  and `saved_segments` (shared definitions).
- In SQL: currently consenting to marketing is `c.consents @> '{"marketing":{"granted":1}}'` (`MARKETING_OK()` in
  services/customers.ts); one pet species is `EXISTS (SELECT 1 FROM jsonb_array_elements(c.pets) pet WHERE pet->>'species' = ?)`.
  `jsonb_item_patch(items, id, patch)` and `jsonb_item_remove(items, id)` change one entry of such an array.
- The API returns the same shapes as before (`addresses[]`, `pets[]`, `consents`, `consent_detail`, `groups`).
- The four tables as they were just before 0010 are saved in `backups/2026-12-24-before-customer-json.json`
  (local, git-ignored, holds personal data).

## Files in PostgreSQL (0007)

Product images and prescription files are rows in `stored_files` (`key` primary key, `area`, `content_type`,
`size_bytes`, `data` BYTEA, `created_at`). Code reads and writes them only through `src/worker/lib/files.ts`:

- `putFileStmt()` and `deleteFileStmt()` return statements, so a file and the row that points at it go in the same
  `batch()`. An upload never leaves a file without its row, or a row without its file. `getFile(db, area, key)` reads one file.
- `area` is `public` or `private`. Public files are product images, served at `/media/<key>` with a one-year immutable
  cache header, so the edge cache answers repeat views. Private files are prescriptions, served only by
  `GET /api/admin/prescriptions/:id` to staff with `rx:review` (audited, `no-store`). `/media/*` reads the public
  area only, so a prescription key cannot be fetched through it.
- `prescriptions.file_key` (renamed from `r2_key`) is a foreign key to `stored_files.key`. Product photos name their
  file in `products.images[].file_key` (since 0009).
- Size limits: 1.5 MB per image (upload route) and 5 MB per prescription. The table allows at most 5 MB and checks
  `octet_length(data) = size_bytes`. `data` uses `STORAGE EXTERNAL`: kept out of line and not recompressed, because
  WebP, JPEG and PDF are already compressed.
- Files count toward the database's disk and backups. At the 60–100 KB a browser-compressed WebP usually takes,
  1,000 product photos come to about 60–100 MB.
- Keys are never reused (time plus a random suffix), so a cached URL never shows a different file. After an image is
  deleted, an edge location that cached it can still serve it until that cache entry expires.

When 0007 was applied to `pet-care`, the one image uploaded after the switch (product 21) was copied from the local
R2 emulation into `stored_files`, byte for byte.

## SQLite → PostgreSQL conversion rules

| SQLite | PostgreSQL | Notes |
|---|---|---|
| `?` placeholders | unchanged | `$N` also works. No casts needed for `? IS NULL`. |
| `INSERT OR IGNORE INTO t …` | `INSERT INTO t … ON CONFLICT DO NOTHING` | OR IGNORE also ignored NOT NULL/CHECK failures; ON CONFLICT covers only unique ones. |
| `INSERT OR REPLACE INTO t …` | `INSERT … ON CONFLICT (key cols) DO UPDATE SET c = excluded.c, …` | needs the conflict target |
| `ON CONFLICT(a, IFNULL(b,0))` | `ON CONFLICT (a, COALESCE(b, 0))` | must match the index expression exactly |
| `last_insert_rowid()` (later statement in the same batch) | `currval(pg_get_serial_sequence('t','id'))`, or one CTE: `WITH e AS (INSERT … RETURNING id) INSERT … SELECT …, e.id FROM e` | only inside the same `batch()`: outside a transaction Hyperdrive may run each statement on a different pooled connection |
| `… WHERE changes() = 1` (statement after a compare-and-set UPDATE) | one CTE statement: `WITH u AS (UPDATE … RETURNING id), p AS (INSERT INTO payments … SELECT … FROM u), n AS (INSERT INTO order_events … SELECT … FROM u) SELECT COUNT(*) AS n FROM u` | read `results[0].n` instead of `meta.changes` (done in `recordCodPayment`) |
| `rowid` | primary key, or `ctid` (`DELETE FROM t WHERE ctid = ANY (ARRAY(SELECT ctid FROM t WHERE … LIMIT n))`) | PostgreSQL has no `DELETE … LIMIT` |
| `json_extract(col, '$.a')` | `(col::jsonb ->> 'a')` (text) or `(col::jsonb -> 'a')` | `->>` gives text. Comparing it with `?` works because the literal is untyped. Cast it for numeric comparisons: `(col::jsonb->>'a')::bigint` |
| `json_each(col)` | `jsonb_array_elements_text(col::jsonb)` / `jsonb_each_text(col::jsonb)` | |
| `json_group_array(x)` / `json_object(…)` / `json(x)` | `json_agg(x)` / `json_build_object(…)` / `x::json` | the adapter returns json as text, so `parseJson` works |
| `strftime('%Y-%m-%dT%H:%M:%fZ','now')` | `now_iso()` | |
| `datetime('now', '-7 days')` | `to_iso(now() - interval '7 days')` | SQLite's `datetime()` gives `YYYY-MM-DD HH:MM:SS`, which compared badly with stored ISO text anyway |
| `datetime(col, '+330 minutes')` / `date(…)` | `to_iso(col::timestamptz + interval '330 minutes')`; IST day: `to_char((col::timestamptz) AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')` | |
| `GROUP_CONCAT(x, sep)` | `string_agg(x, sep ORDER BY …)` | arguments must be text: `string_agg(a || ' × ' || qty, ', ')` works because `text \|\| bigint` is defined |
| `LIKE` (case-insensitive for ASCII in SQLite) | `ILIKE` | PostgreSQL LIKE is case-sensitive and treats `\` as an escape character: strip `\` from user input along with `%` and `_` |
| `x = ? COLLATE NOCASE` | `lower(x) = lower(?)`, or make the column CITEXT | |
| `MAX(a, b)` / `MIN(a, b)` (scalar) | `GREATEST(a, b)` / `LEAST(a, b)` | GREATEST/LEAST ignore NULL arguments, whereas SQLite returned NULL |
| `IFNULL(a, b)` | `COALESCE(a, b)` | |
| `instr(a, b)` | `strpos(a, b)` | `substr`, `lower`, `upper`, `trim`, `length`, `abs` and `round` work as before |
| bare columns with `GROUP BY` (`SELECT oi.product_id, oi.product_name … GROUP BY oi.product_id`) | add every column to `GROUP BY`, or aggregate it (`MAX(oi.product_name)`) | PostgreSQL rejects bare columns unless they are functionally dependent on a grouped primary key |
| `ORDER BY x` / `x DESC` on nullable columns | add `NULLS FIRST` (for ASC) / `NULLS LAST` (for DESC) to keep SQLite's order | SQLite puts NULLs first in ASC and last in DESC; PostgreSQL does the opposite |
| booleans as numbers: `SUM(a > b)`, `x + (a = b)` | `SUM((a > b)::int)`, `COUNT(*) FILTER (WHERE a > b)` | selected booleans come back as 1/0 anyway |
| integer flag as a condition: `WHERE is_active`, `NOT stackable` | `WHERE is_active = 1`, `stackable = 0` | PostgreSQL requires a boolean |
| `"text"` used as a string literal | `'text'` | in PostgreSQL, double quotes always mean an identifier |
| comparing TEXT with BIGINT columns (`audit_logs.resource_id = o.id`) | `resource_id = o.id::text` | literals coerce; columns don't |
| output alias in `WHERE`/`HAVING`, or inside an `ORDER BY` expression | repeat the expression | a bare alias in `ORDER BY` or `GROUP BY` is fine |
| `LIMIT -1` | `LIMIT ALL` | |
| `CAST(x AS REAL)` | `CAST(x AS double precision)` | |
| `SELECT DISTINCT … ORDER BY expr` | expr must be in the select list | |

Integer division behaves as in SQLite: `bigint / bigint` truncates. `SUM` of a BIGINT returns `numeric`, which the adapter converts to a number.

### Things that do not exist with Hyperdrive (transaction-mode pooling)

Session state does not survive outside a transaction, that is, outside one `batch()` or one statement. This rules
out `SET …`, temp tables, `currval`/`lastval` across separate calls, session advisory locks, `LISTEN`/`NOTIFY`
and SQL-level `PREPARE`. There is deliberately no interactive transaction API. Use `batch()` together with
compare-and-set statements (`UPDATE … WHERE version = ?`) and CTEs, as the code already does for stock and order versions.

## Running it

| Command | What it does |
|---|---|
| `npm run db:migrate` | applies pending `migrations-pg/NNNN_*.sql` to `DATABASE_URL`. Each file runs in one transaction with its `schema_migrations` row (name, sha-256 checksum, time). A file edited after it was applied stops the run, so never edit an applied migration; add `0006_…`. Uses an advisory lock and one connection. |
| `npm run db:migrate:status` | lists which migrations are applied and which are pending, without changing anything |
| `npm run db:seed` | loads `seed/dev-seed.pg.sql` in one transaction, and skips if products already exist. It refuses when `ENVIRONMENT=production` is set. `-- --file path.sql` loads another file. |
| `npm run dev:worker` | local Worker on :8787 against the database (see above) |
| `npm test` | unit tests, including the placeholder compiler, error mapping, and the identity-table list matching `migrations-pg` |
| `npm run test:pg` | adapter integration tests against the real database, using one connection and only session-local TEMP tables |

`DATABASE_URL` comes from the environment or `.dev.vars`. The scripts treat `sslmode=require` as libpq does:
encrypted, certificate not verified. Set `DATABASE_CA_CERT=path/to/aiven-ca.pem` (download it from the Aiven console) to
verify the server. The scripts never print the URL, and errors are masked.

**Staging/production database:** `DATABASE_URL='postgres://…' npm run db:migrate`, run from a trusted machine.

**Production Hyperdrive** (the owner has not logged in to Cloudflare yet; `wrangler.jsonc` has placeholder ids):

```
npx wrangler login
npx wrangler hyperdrive create petstore-prod --connection-string="postgres://USER:PASSWORD@HOST:PORT/DB?sslmode=require" \
  --caching-disabled --origin-connection-limit=5
# put the returned id into env.production.hyperdrive[0].id (and the same for staging with its own database)
```

- `--caching-disabled` is required, because Hyperdrive would otherwise serve cached reads that writes do not invalidate.
- `--origin-connection-limit`: **the Aiven server allows 20 connections in total, 3 of them reserved for
  superusers, and other projects' databases share them.** About 13 were in use on 23 Dec 2026, which leaves only
  about 4 free. Hyperdrive's default pool, about 20, could exhaust the server. Check how many are free before choosing a limit.
- Workers Free allows 100,000 Hyperdrive queries a day, 6 simultaneous connections per invocation (we use 1), and 10 ms CPU per request.

## Measured performance (local dev machine → Aiven, 23 Dec 2026)

- In workerd via local Hyperdrive, connect + TLS + auth took **550–680 ms** for every request. workerd cannot keep
  connections between requests and the local emulation does not pool.
- One query round trip took **75–120 ms** (`select 1` 75–95 ms).
- Storefront endpoints took 0.7–0.9 s each locally: one connect plus 1–4 queries. `/api/store/config` takes 10 ms
  when the settings cache is warm, with no connection.
- In production, connecting to Hyperdrive is cheap because Hyperdrive keeps the database connections open.
  Every query still crosses Hyperdrive → Aiven, so **round trips per request are the main cost**: send writes
  with `batch()` (one round trip), and fold several reads into one SELECT on hot paths.
- Not yet measured: CPU time per request on Workers Free (10 ms). It covers the pg protocol parsing and, for
  large lists, JSON. Check with `wrangler tail` after the first deploy.

## Conversion status

All service SQL now runs on PostgreSQL (23 Dec 2026). The last SQLite-only statements were converted in
access.ts, campaigns.ts, catalog.ts, customers.ts, importexport.ts, inventory.ts, messaging.ts, orders.ts and
reports.ts (`group_concat` → `string_agg`, `INSERT OR IGNORE` → `ON CONFLICT DO NOTHING`, `IFNULL` in the
reminder-rule conflict target → `COALESCE`, `last_insert_rowid()` → `currval(pg_get_serial_sequence(…))` in the
same batch, `json_extract` → `->>`, `COLLATE NOCASE` → `lower()`, scalar `MAX(a, b)` → `GREATEST`, bare
`GROUP BY` columns aggregated, the IST day via `to_char(… AT TIME ZONE 'Asia/Kolkata')`, and `LIKE` → `ILIKE`
for names and order numbers).

Checked against `pet-care` through `npm run dev:worker` with no server errors:

| Suite | Result |
|---|---|
| `tests/e2e/admin-ui.mjs` (every admin page, 1440 px and 390 px) | 34/34 pages clean |
| `tests/e2e/admin-flows.mjs` (products, orders, statuses, refunds, stock, COD, categories, coupons, campaigns, tags, settings) | 12/12 |
| `tests/e2e/acceptance.mjs` (checkout, oversell lock, COD, reminders, WhatsApp STOP, consents, campaigns, OAuth, cron) | 44/44 |
| `tests/e2e/mcp.mjs` | 38/38 |
| a smoke run of the other admin writes and searches (groups, merge, segments, reminder rules, batches, zones, staff, templates, reminders, CSV export and import preview, settings) | 78 calls, 0 server errors |

These suites write test data to `pet-care`, because there is no separate test database.

**Running the Postgres stack next to the D1 one:** the Vite proxy target comes from `API_ORIGIN`
(default `http://127.0.0.1:8787`). For example:

```
npm run dev:worker -- --port 8788 --ip 127.0.0.1 --inspector-port 9239 --var PUBLIC_BASE_URL:http://localhost:8788
API_ORIGIN=http://127.0.0.1:8788 npx vite --port 5175 --strictPort
node tests/e2e/admin-flows.mjs http://localhost:5175
node tests/e2e/acceptance.mjs http://localhost:8788
```

`PUBLIC_BASE_URL` must match the address the OAuth and MCP tests use.

User search text goes through `likeText()` (lib/context.ts), which escapes `\`, `%` and `_`, so a search ending in a backslash no longer fails and `100%` matches literally.

**Other leftovers from D1:**
- `docs/DATA_BUDGET.md`, `docs/DEPLOYMENT.md` and `README.md` still describe D1. The D1 row and query budgets no
  longer apply; the constraint now is the connection budget above.
- `scripts/backup-d1.mjs` is D1-only and its npm script was removed. A `pg_dump`-based backup is still to do;
  Aiven also takes its own backups.
- `migrations/` (D1) and `seed/dev-seed.sql` are kept for reference only.
