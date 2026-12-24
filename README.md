# Pet Store — single-vendor pet care e-commerce for India

This is a storefront, an admin panel and a remote MCP server for one pet shop: food, supplies and vet medicines, priced in INR. It runs on Cloudflare Workers (static assets, KV and a single cron trigger) with Cloudflare D1 (SQLite) as its database, on the free plans. The same code also runs on PostgreSQL (Aiven): one setting, `DB_ENGINE` in `.dev.vars`, picks the database ([docs/DATABASE_SWITCH.md](docs/DATABASE_SWITCH.md)). Product photos are uploaded to a public GitHub repository and the database keeps only their links ([docs/IMAGES.md](docs/IMAGES.md)); prescription files stay private in D1. Cloudflare R2 is not used. There is no Shopify and no VPS.

- **Storefront.** Category and search listings with filters, product pages with variants, MRP and stock state, and cart with live server-side pricing. Guest checkout needs only name, mobile, address and PIN. Customers pay cash on delivery (COD) or through Razorpay. They track orders through signed links, or see their order history after a WhatsApp OTP. A notification preference page lets them opt out at any time.
- **Admin panel (`/admin`).**
  - Sales and stock: products (variants, images, GST/HSN, medicine class), inventory with batches and expiry, orders with a full lifecycle (COD, refunds, prescriptions, invoices), discounts, delivery zones by PIN.
  - Customers: customer CRM (pets, tags, groups, segments, consent, merge, erase).
  - Messaging: replenishment reminders, WhatsApp inbox, templates and campaigns.
  - Control: approvals, reports, CSV import/export, staff roles, AI access and audit log.
- **MCP server (`/mcp`).** The owner can run the store from Claude or another MCP client. It uses OAuth 2.1 with PKCE and scoped permissions. Refunds, mass messages, merges and sensitive settings need human approval. Every call is audited.

## Quick start (local)

```bash
npm install
cp .dev.vars.example .dev.vars          # set APP_SECRET to 32+ random characters
npm run dev:worker                      # API + MCP on http://localhost:8787, on the database DB_ENGINE names
node scripts/staff-password.mjs you@example.com --name "Your Name"   # first owner of an empty store
npm run dev                             # UI with hot reload on http://localhost:5173 (proxies to :8787)
```

The local database lives in `.wrangler/state` (git-ignored). To fill it from the earlier PostgreSQL database instead of starting empty, see [docs/D1.md](docs/D1.md) (`npm run db:copy-from-pg`).

- Storefront: http://localhost:5173
- Admin panel: http://localhost:5173/admin. Staff sign in with email and password; there is no passwordless sign-in.
- WhatsApp runs on a mock provider locally. Messages appear in the Worker log and in **Admin → Message queue**. Use `POST /webhooks/whatsapp/simulate` with `{"phone":"98…","text":"STOP"}` to simulate customer replies.
- OTP codes are returned as `dev_code` in development.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` / `npm run dev:worker` | Vite UI / Worker locally |
| `npm run typecheck` | TypeScript for Worker and UI |
| `npm test` | Unit tests (vitest) |
| `npm run test:d1` | The services' SQL on a throwaway local D1 database (products, orders, stock, customers, reports, every read-only operation) |
| `npm run test:pg` / `test:db` | The same tests on PostgreSQL (PGlite, in memory) / on both |
| `npm run test:e2e` | Acceptance + MCP end-to-end suites against a running Worker (`node tests/e2e/acceptance.mjs [baseUrl]`) |
| `npm run test:ui` | Admin panel in headless Chrome: every page renders cleanly (`admin-ui.mjs`), then 11 everyday tasks clicked through (`admin-flows.mjs`). Needs `npm run dev` + the Worker; pass the UI URL, e.g. `node tests/e2e/admin-ui.mjs http://localhost:5173` |
| `npm run build` | Production UI bundle → `dist/client` |
| `npm run docs:mcp` | Regenerate [docs/MCP_TOOLS.md](docs/MCP_TOOLS.md) from code |
| `npm run deploy:staging` / `deploy:production` | Build and deploy |
| `npm run db:migrate` / `db:migrate:status` | Apply / list D1 migrations on the local database |
| `npm run db:migrate:remote` | Apply D1 migrations to the production database on Cloudflare |
| `npm run db:migrate:pg` | Apply `migrations-pg/` to PostgreSQL (`DATABASE_URL`, schema `shop`) |
| `npm run db:copy -- --to postgres\|d1` | Copy the data between local D1 and PostgreSQL ([docs/DATABASE_SWITCH.md](docs/DATABASE_SWITCH.md)) |
| `npm run db:copy-from-pg` | Old one-time copy from the 23 Dec PostgreSQL layout (`public` schema) into the local D1 ([docs/D1.md](docs/D1.md)) |
| `node scripts/backup-d1.mjs production` | SQL export plus Time Travel bookmark |

## Project layout

```
migrations/            D1 schema (forward-only; applied by wrangler, recorded in d1_migrations)
src/worker/            Cloudflare Worker (Hono)
  index.ts             routing, OAuth provider, cron entry
  routes/              store (public), admin, webhooks, oauth consent, seo/media
  ops/index.ts         ONE registry of business operations, used by the admin API and MCP tools
  mcp/server.ts        MCP JSON-RPC (Streamable HTTP)
  services/            domain logic: catalog, inventory, pricing, orders, payments, customers,
                       discounts, delivery, reminders, messaging, whatsapp, campaigns, approvals,
                       reports, access (OTP), auth (staff), import/export, prescriptions, settings
  lib/                 context/permissions, D1 helpers, crypto, phone, time (IST), csv, errors
  cron.ts              10-minute job: expire unpaid → reminders → campaigns → outbox
src/web/               React SPA (Vite + Tailwind)
  store/               storefront
  admin/               admin panel (pages/, ui.tsx kit, session.tsx)
  lib/                 API clients, formatting
tests/unit/            vitest
tests/integration/     services.suite.ts, run on a throwaway local D1 (d1.test.ts) and on PGlite (pg.test.ts)
tests/e2e/             acceptance.mjs (SRS §11), mcp.mjs (OAuth + MCP), admin-ui.mjs + admin-flows.mjs (browser)
docs/                  deployment, API, MCP tools, roles, compliance, admin guide, test evidence
```

## How the important guarantees are enforced

| Guarantee | Mechanism |
|---|---|
| Never oversell | A trigger on `products` refuses any variant with `stock_reserved > stock_on_hand` or negative stock, and reserve, commit and release run in atomic D1 batches. A race for the last units produces clean `OUT_OF_STOCK` errors. |
| Order history is trustworthy | Every transition inserts `order_events(order_id, seq)` with `UNIQUE(order_id, seq)`, which acts as an optimistic lock. History, audit and consent tables are append-only (triggers). |
| No double charge, refund or message | Idempotency keys on checkout and writes. Razorpay webhooks are de-duplicated by event id. Approvals are claimed exactly once. Outbox jobs use a `UNIQUE dedupe_key`, and *ambiguous* sends are never retried automatically. |
| Prices can't be tampered with | The server builds every quote and order from the database. The client total is only compared (`expected_total_paise`). |
| Consent is real | Separate purposes, nothing preselected, append-only ledger. Consent is re-checked at send time. STOP keywords are handled. AI clients can't opt anyone in. |
| AI is fenced | Role ∩ scopes, tool list filtered to what the client can call, human approval for risky actions, PII masking without the `customers.pii` scope, and full audit. |
| Medicines are gated | Medicine class per product. Launch gates keep regulated sales and medicine messaging **off**. Prescription review happens before fulfilment, and prescription files are stored privately in D1, where only staff with prescription-review access can open them. |

## Documentation

- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): Cloudflare setup, secrets, Access (SSO+MFA), Razorpay, WhatsApp, backups, rollback, go-live checklist
- [docs/ADMIN_GUIDE.md](docs/ADMIN_GUIDE.md): day-to-day use of the admin panel
- [docs/API.md](docs/API.md): HTTP endpoints
- [docs/MCP_TOOLS.md](docs/MCP_TOOLS.md): every MCP tool, argument and scope (generated)
- [docs/ROLES.md](docs/ROLES.md): role and permission matrix
- [docs/COMPLIANCE.md](docs/COMPLIANCE.md): launch gates, consent/DPDP, GST invoice, payments, WhatsApp policy
- [docs/D1.md](docs/D1.md): the database: local setup, migrations, copying the PostgreSQL data, creating the Cloudflare database
- [docs/IMAGES.md](docs/IMAGES.md): product photos on GitHub
- [docs/DATA_BUDGET.md](docs/DATA_BUDGET.md): staying inside D1 Free limits (500 MB per database, daily reads/writes), automatic pruning, query rules
- [docs/TESTING.md](docs/TESTING.md): test evidence mapped to the SRS acceptance criteria
