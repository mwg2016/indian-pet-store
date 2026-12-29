# Test evidence

Last full run: 29 December 2026, on a local Worker with throwaway D1 databases. WhatsApp used the mock provider and Razorpay had no keys, so nothing here proves a real payment or a real WhatsApp message.

| Suite | Command | Result |
|---|---|---|
| Types | `npm run typecheck` | Pass |
| Unit | `npx vitest run tests/unit` | 113 of 113 |
| Services on D1 | `npm run test:d1` | 18 of 18 |
| Services on PostgreSQL (PGlite) | `npm run test:pg` | 18 of 18 |
| Acceptance over HTTP | `node tests/e2e/acceptance.mjs` | 46 of 46 |
| OAuth and MCP | `node tests/e2e/mcp.mjs` | 39 of 39 |
| Admin pages in Chrome, desktop and mobile | `node tests/e2e/admin-ui.mjs` | 34 of 34 pages clean |
| Everyday admin tasks in Chrome | `node tests/e2e/admin-flows.mjs` | 12 of 12 |

GitHub Actions (`.github/workflows/ci.yml`) runs the first four and the production build on every push to `main` and every pull request. The end-to-end suites are run by hand.

## SRS acceptance criteria (section 11)

| Area | Covered by | Not tested yet |
|---|---|---|
| Checkout / CRM | acceptance: guest COD order, repeat phone links to one customer, bad PIN, phone and coupon refused | A Razorpay order with test keys; checkout clicked through in a browser |
| Inventory / payments | acceptance: 11 buyers for 8 units give 8 orders, cancel releases stock | Signed, duplicate and invalid Razorpay webhooks |
| Order operations | acceptance, admin-flows, mcp: transitions, COD collection, refunds executed once, audit | |
| Reminders | acceptance and unit: 10 days less 2 from delivery (IST), opt-out cancels | Delivery of a real template |
| Campaigns | acceptance and admin-flows: opted-in only, preview, estimate, confirmation, medicine blocked | Delivery and read reports from Meta |
| MCP / security | mcp: PKCE, scopes, masking, approval, revocation. acceptance: CSRF, Origin, anonymous access refused | A recorded session in Claude and in ChatGPT |
| Cloudflare | Usage counters and warnings (services suite) | Load test on the live Free plan; backup restore drill |
| Storefront / compliance | acceptance: unclassified medicine blocked. unit: SEO head, invoice GST split | Accessibility check; the accountant's approval of the invoice |

## Running the end-to-end suites

They create orders and customers: use a throwaway database, never the live one. The seed is for an empty D1 database.

```bash
npm run build
npx wrangler d1 migrations apply pet-care --local --persist-to /path/to/tmp-db
npx wrangler d1 execute pet-care --local --persist-to /path/to/tmp-db --file seed/dev-seed.sql
DB_ENGINE=d1 node scripts/staff-password.mjs owner@petstore.test --name "Test Owner" --persist-to /path/to/tmp-db
npm run dev:worker -- --port 8911 --persist-to /path/to/tmp-db --var DB_ENGINE:d1 --var PUBLIC_BASE_URL:http://localhost:8911 --test-scheduled
```

Then, in a second terminal, with `ADMIN_PASSWORD` set to the password you chose: `node tests/e2e/acceptance.mjs http://localhost:8911`, and the same address for the other three. Run acceptance first on a fresh database: its stock counts assume the seed.
