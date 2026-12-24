# Switching the database: D1 or PostgreSQL (DB_ENGINE)

The Worker runs on either database with the same code. One setting picks it:

| `DB_ENGINE` | Database | Schema |
|---|---|---|
| `postgres` (also `pg`, `postgresql`, `aiven`) | PostgreSQL at `DATABASE_URL` (Aiven, database `pet-care`) | `migrations-pg/`, in the schema `shop` |
| `d1` (default when unset; also `sqlite`, `cloudflare`) | Cloudflare D1 `pet-care`; locally `.wrangler/state` | `migrations/` |

## Switch (local development)

1. In `.dev.vars`, set `DB_ENGINE=postgres` or `DB_ENGINE=d1`.
2. Stop the Worker (Ctrl+C) and start it again: `npm run dev:worker`. Its first line names the database it is using.

That is all; nothing else changes. Vite (port 5173) does not need a restart.

**The two databases do not sync.** Data added on one is not on the other. Before switching, copy the data across:

```bash
npm run db:copy -- --to postgres --dry-run   # D1 → PostgreSQL: show what would be copied
npm run db:copy -- --to postgres --replace   # D1 → PostgreSQL: empty shop's tables, then copy (one transaction)
npm run db:copy -- --to d1                   # PostgreSQL → D1 (the local D1 must be empty: see below)
```

The copy reads the source only. It writes PostgreSQL in one transaction, so an error leaves it unchanged. Ids are kept and the identity sequences are moved past the largest id. For `--to d1`, first move `.wrangler/state/v3/d1` aside (keep it as a backup), then run `npm run db:migrate` and the copy.

## How the Worker reaches PostgreSQL

workerd, the Workers runtime, cannot verify Aiven's own certificate authority. So the Worker never connects to `DATABASE_URL` directly: it goes through the **Hyperdrive** binding `HYPERDRIVE`.

- **Locally**, `npm run dev:worker` points that binding at `DATABASE_URL` from `.dev.vars`; wrangler makes the TLS connection. The URL is never printed. `wrangler.jsonc` holds only a placeholder. If the Worker is started another way (`npx wrangler dev`) with `DB_ENGINE=postgres`, API calls answer "start the Worker with `npm run dev:worker`".
- **In production**, the Worker would need a real Hyperdrive config: `npx wrangler hyperdrive create …` with `--caching-disabled` and a small `--origin-connection-limit`. The Aiven server allows 20 connections, and only a few are free. Production in `wrangler.jsonc` is still D1, and it has no Hyperdrive binding yet.
- **One connection per request.** It opens on the first query and closes when the request, and any background work it started, has finished. Locally, each request spends about 0.6 s connecting to Aiven, so a page is slower than on local D1. In production, Hyperdrive keeps connections open.

## The PostgreSQL schema

- `npm run db:migrate:pg` applies `migrations-pg/*.sql` in the schema **`shop`** of the `pet-care` database (`--status` lists them). The first run also sets the database's default `search_path` to `shop, public`, so every connection finds the store's tables without a prefix.
- The **old tables in `public`** (the layout from 23 Dec 2026, about 50 tables) are left as they were, as a backup. The app does not use them. They can be dropped when no longer wanted; to see them in DBeaver or psql, write `public.<table>`.
- `migrations-pg/0001_init.sql` is the twin of `migrations/0001_init.sql`: the same tables, columns and JSON shapes. Its triggers raise the same error texts as D1's (for example `CHECK constraint failed: variants_reserved_le_on_hand` when stock would oversell). A new migration needs both files, `migrations/000N_….sql` and `migrations-pg/000N_….sql`.

## Writing SQL for both

Service code calls `ctx.db` and does not know which database it has. Where the two dialects differ, the code writes both versions:

- `pick(db, sqliteSql, postgresSql)` (in `lib/context.ts`) picks the text for the running database. `greatest(db)` gives the two-value maximum, `max` or `GREATEST`.
- `lib/variants.ts` has helpers for the JSON columns: `jsonEach`, `jsonValues`, `jpath`, `jsonLength`, `jf`/`vf` (fields of a variant), `HOLDS_ITEM`, `NEXT_ID`, `variantEach`.
- The PostgreSQL adapter (`lib/db.ts`) puts values into the SQL as quoted literals: the column decides the type. It sends `LIKE` as `ILIKE`, so matching ignores case as in SQLite. It runs a `batch()` as one transaction in one round trip.
- Avoid what only SQLite accepts: `IS ?` (write `IS NOT DISTINCT FROM ?`), `typeof()`, `json_extract`/`json_each` outside `pick`, two-argument `max()`/`min()`, columns in `SELECT` that are not in `GROUP BY`, `"double quotes"` around text.

## Tests

| Command | What runs |
|---|---|
| `npm run test:pg` | the service tests on PostgreSQL in **PGlite** (real PostgreSQL in WebAssembly, in memory): `migrations-pg/` is applied to a fresh schema `shop`; nothing touches Aiven |
| `npm run test:d1` | the same tests on a throwaway local D1 |
| `npm run test:db` | both |
| `npm test` | unit tests, including the PostgreSQL adapter's literals and error mapping |

The tests are in `tests/integration/services.suite.ts`; `d1.test.ts` and `pg.test.ts` run that suite on each database.
