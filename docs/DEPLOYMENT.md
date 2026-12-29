# Deployment, operations, backup and rollback

> **28 Dec 2026:** the store runs on **Aiven PostgreSQL** (schema `shop`, `DB_ENGINE=postgres`, [DATABASE_SWITCH.md](DATABASE_SWITCH.md)). To go live on that setup, follow [Going live on Aiven](#going-live-on-aiven-current-setup) below; sections 1–13 describe the D1 setup. Product photos and encrypted prescriptions are in the GitHub images repository ([IMAGES.md](IMAGES.md)). Cloudflare R2 is not used.

## Going live on Aiven (current setup)

`wrangler.jsonc → env.production` is already set for this: `DB_ENGINE` is `postgres`, the Worker reaches Aiven through a
Hyperdrive binding, and without a domain the store runs on `workers.dev`. A D1 binding sits beside it, so changing
`DB_ENGINE` to `d1` and deploying moves the site to Cloudflare D1 ([DATABASE_SWITCH.md](DATABASE_SWITCH.md#switch-live-site)).
Run from the project folder in PowerShell, once:

```powershell
npx wrangler login                          # opens the browser; sign in to Cloudflare
npx wrangler kv namespace create OAUTH_KV   # put the printed id in env.production.kv_namespaces
node scripts/hyperdrive-create.mjs          # reads DATABASE_URL from .dev.vars; put the printed id in env.production.hyperdrive
npx wrangler d1 create pet-care --location apac   # put the printed id in env.production.d1_databases (needed even while unused)
npm run deploy:production                   # prints https://indian-pet-store.<subdomain>.workers.dev
```

Put that address in `env.production.vars.PUBLIC_BASE_URL`, then set the secrets and deploy again:

```powershell
npx wrangler secret put APP_SECRET --env production     # paste the SAME value as in .dev.vars
npx wrangler secret put GITHUB_TOKEN --env production   # the same token as in .dev.vars
npm run deploy:production
```

- `APP_SECRET` must be identical to the one in `.dev.vars`: prescriptions on GitHub are encrypted with it, and signed
  order links and sessions depend on it. A different value makes existing prescriptions unreadable.
- `DATABASE_URL` is not a Worker secret: Hyperdrive holds the connection.
- Hyperdrive is created with caching off (the admin must never see results older than the last save), at most 5
  connections to Aiven (the server allows 20 in all and is shared) and `sslmode=require`. Hyperdrive is included in the
  Workers Free plan; that plan allows 100,000 database queries a day.
- Staff sign in with the same email and password as locally: it is the same database.
- The live site and `npm run dev:worker` use the same data. Anything done locally shows on the live site.
- A new, empty database instead: `npm run db:migrate:pg` creates the tables (no store data, only the built-in roles,
  page texts and attributes), then `node scripts/staff-password.mjs owner@example.com --name "Full name"` creates the
  owner (with `DB_ENGINE=postgres` the script writes to `DATABASE_URL`). Make a new `APP_SECRET` for it, and a new
  Hyperdrive.
- Check: `https://<address>/api/health` returns `{"ok":true,"env":"production","db":"postgres"}`.
- Later code changes: `npm run deploy:production`. New migrations, before deploying: `npm run db:migrate:pg`, and
  `npm run db:migrate:remote` so the Cloudflare D1 stays ready for a switch.

This guide takes the store from an empty Cloudflare account to production. On Cloudflare it uses one Worker, static assets, one D1 database, one KV namespace and one cron trigger. You need Node 20+ and a Cloudflare account. Run `npx wrangler login` once.

## 1. Create the resources

Run each block once per environment. Production names are shown; for staging, use `-staging` names and `--env staging`.

```bash
npx wrangler d1 create pet-care --location apac  # copy database_id into wrangler.jsonc → env.production (staging: pet-care-staging)
npx wrangler kv namespace create OAUTH_KV        # copy id into env.production.kv_namespaces
```

In `wrangler.jsonc`, replace every `REPLACE_WITH_*` placeholder:
- your domain in `routes` and `PUBLIC_BASE_URL`
- the D1 and KV ids

`PUBLIC_BASE_URL` must be the exact public origin (`https://shop.example.in`). OAuth metadata and the MCP resource identifier are derived from it.

Apply the schema:

```bash
npm run db:migrate:remote        # wrangler d1 migrations apply pet-care --remote --env production
```

Create real categories and products in the admin panel, or import them from CSV. To move the data you already have locally, see [D1.md](D1.md).

## 2. Secrets

Set each secret with `npx wrangler secret put <NAME> --env production`.

| Secret | Required | Notes |
|---|---|---|
| `APP_SECRET` | yes | 32+ random characters (`openssl rand -base64 48`). Signs order/preference links and hashes OTPs. Rotating it invalidates existing order links and sessions. |
| `OWNER_EMAIL` | with Cloudflare Access | The first person to sign in through Access with this email becomes the **owner**. With password sign-in, create the owner with `scripts/staff-password.mjs` instead (step 3). |
| `CF_ACCESS_TEAM_DOMAIN` | optional | e.g. `https://yourteam.cloudflareaccess.com` (step 3, extra layer). |
| `CF_ACCESS_AUD` | optional | Application Audience (AUD) tag of the Access application (step 3). |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` | for online payments | Live keys only after Razorpay KYC/activation. |
| `RAZORPAY_WEBHOOK_SECRET` | for online payments | The secret you type when creating the webhook (step 4). |
| `WA_PHONE_NUMBER_ID` / `WA_ACCESS_TOKEN` | for WhatsApp | From Meta → WhatsApp → API setup. Use a **System User** permanent token, not the 24-hour test token. |
| `WA_APP_SECRET` | for WhatsApp | Meta app → Settings → Basic → App secret. Used to verify webhook signatures. |
| `WA_VERIFY_TOKEN` | for WhatsApp | Any random string; you type the same value in the Meta webhook setup. |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | recommended | Bot protection on checkout and OTP. If they are not set, the check is skipped. |

Behaviour without some secrets:
- Without `RAZORPAY_*`, checkout offers only cash on delivery (COD).
- Without `WA_*`, nothing is sent. With `WHATSAPP_PROVIDER=meta`, sends fail and stay in the message queue (outbox) for retry.

## 3. Staff sign-in

Staff sign in at `/admin/login` with their email and a password. There is no sign-in without a password.

1. Create the owner's password from a terminal signed in to Cloudflare (`npx wrangler login`): `node scripts/staff-password.mjs owner@example.com --name "Full name" --remote --env production`. In an empty store this creates the owner. The password is typed twice and never shown. Use the same command later if the owner is locked out or forgets it.
2. The owner signs in and adds each staff member in **Admin → Staff users** with a role and a password, and gives it to them in person or on a call. Everyone can change their own password from the account menu.
3. Five wrong passwords in a row lock that account for 15 minutes. One network address gets at most 20 wrong attempts per 15 minutes. Every sign-in and failed attempt is in the audit log.

Passwords are stored as PBKDF2-SHA256 hashes with 25,000 iterations (`src/worker/lib/password.ts`), about 4 ms of CPU per sign-in so it fits the Workers free plan's 10 ms. On a paid plan you can raise `PASSWORD_ITERATIONS` (Workers allow up to 100,000); older hashes are upgraded when each person next signs in.

### Optional extra layer: Cloudflare Access (SSO + MFA)

Password sign-in has no second factor. To add one, put Cloudflare Access in front of the admin (free for small teams):

1. In Zero Trust, go to **Settings → Authentication** and add an identity provider: Google Workspace, Microsoft Entra ID or one-time PIN. Enforce MFA at the identity provider, or add an Access policy requiring it.
2. Go to **Access → Applications → Add → Self-hosted** and enter:
   - Domain: your domain.
   - Paths: `admin`, `api/admin`, `authorize`.
   - Policy: *Allow* emails in your staff list (or an email domain). Require MFA.
   - Session duration: 12–24h.
3. Copy the application's **AUD tag** into `CF_ACCESS_AUD`.
4. Add each staff member in **Admin → Staff users** with a role. Access lets them through the door. The role in the app decides what they can do. Unknown emails are refused even if Access lets them in. Someone who arrives through Access is signed in without the password form.

The Worker verifies the Access JWT itself (signature, audience, issuer and expiry). It then issues its own `ps_admin` session cookie (HttpOnly, Secure, SameSite=Strict). Admin writes also need the `x-csrf-token` header and a same-origin `Origin` header.

## 4. Razorpay (online payments)

1. In the Dashboard, go to **Settings → API Keys** and generate keys (test mode first). Set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET`.
2. Go to **Settings → Webhooks → Add**:
   - URL: `https://<domain>/webhooks/razorpay`
   - Secret: `RAZORPAY_WEBHOOK_SECRET`
   - Events: `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`, `refund.failed`
3. In **Admin → Settings → Checkout**, enable online payments.

How payments are handled:
- **Trust and duplicates.** Payment is confirmed only server-side, by checkout signature verification or a signed webhook. Either way the server re-fetches the payment from Razorpay and checks the amount and currency. Duplicate webhooks are ignored.
- **Unpaid orders.** These hold stock for the configured window. The cron job reconciles them with Razorpay before releasing anything.
- **Refunds.** They go through the Razorpay Refunds API and always need owner/admin approval (step 9).

## 5. WhatsApp Cloud API

1. In Meta Business Manager, create an app (type *Business*) and add **WhatsApp**. Verify the business and add your phone number.
2. Go to **WhatsApp → Configuration → Webhook**:
   - Callback URL: `https://<domain>/webhooks/whatsapp`
   - Verify token: `WA_VERIFY_TOKEN`
   - Subscribe to `messages`.
3. In **WhatsApp Manager → Message templates**, create templates with **exactly** the same names and variable order as in **Admin → Templates**:
   - `order_confirmation` (utility)
   - `order_status_update` (utility)
   - `payment_received` (utility)
   - `replenishment_reminder` (utility or marketing; see the compliance notes)
   - `weekend_offer` (marketing)
   - `login_code` (authentication, with a **Copy code** button)

   After Meta approves each one, set its status to *approved* in the admin panel. Only approved templates are ever sent.
4. Set `WHATSAPP_PROVIDER=meta` (the production default) and the `WA_*` secrets.

Sending rules:
- Sends only happen inside the configured IST send window and under the daily cap.
- Consent and suppression are re-checked at send time.
- A failed send whose outcome is uncertain is marked *ambiguous* and is **never retried automatically**. Check it in **Admin → Message queue**.

## 6. Turnstile (bot protection)

Create a widget for your domain and set `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`. The checkout and the OTP request then require a valid token.

## 7. Build and deploy

```bash
npm ci
npm run typecheck && npm test
npm run deploy:production      # vite build → wrangler deploy --env production
```

Smoke test after every deploy:
- `GET /api/health` returns `{"ok":true,"env":"production"}`.
- `GET /.well-known/oauth-protected-resource/mcp` lists `https://<domain>/mcp`.
- Open the storefront, add to cart and get a quote for a PIN code.
- Sign in to `/admin`. The dashboard loads.
- In Razorpay test mode, place a ₹1 order and refund it through Approvals.

Staging uses `npm run db:migrate:staging` and `npm run deploy:staging`. You can run the end-to-end suites against staging with a staff password: `ADMIN_EMAIL=… ADMIN_PASSWORD=… node tests/e2e/acceptance.mjs https://staging.example.in`.

## 8. Connect an AI assistant (MCP)

The MCP server is at `https://<domain>/mcp` (Streamable HTTP, OAuth 2.1 with PKCE). In Claude: **Settings → Connectors → Add custom connector**, paste the URL, sign in with your staff email and password (or through Cloudflare Access), and pick scopes on the consent screen.

What an AI client can do:
- It acts as the staff member who approved it, with role ∩ granted scopes.
- Tokens last 1 hour; refresh tokens last 30 days.
- Revoke access in **Admin → AI / MCP access**.

The full tool reference is in [MCP_TOOLS.md](MCP_TOOLS.md).

## 9. Approvals and sensitive settings

`messaging.mcp_confirm_mode` decides how AI-initiated refunds, campaign sends and merges are confirmed:
- `admin_ui` (default, recommended): a person approves in **Admin → Approvals**.
- `client`: the AI client may confirm with the approval token, but only if the staff member has the permission themselves.

Changing this setting, the compliance flags or message rates is owner-only. Through MCP these changes always need approval.

## 10. Backups and restore

| Layer | What | How |
|---|---|---|
| D1 Time Travel | Point-in-time restore of the database (7 days on the free plan, 30 on paid) | `npx wrangler d1 time-travel info pet-care --env production` shows the current bookmark. To restore: `npx wrangler d1 time-travel restore pet-care --env production --timestamp=<ISO time>` (or `--bookmark=`). |
| SQL export | Full off-site copy | `node scripts/backup-d1.mjs production` writes `backups/petstore-production-<time>.sql`. Run it daily (Task Scheduler or cron) and before every migration. Store the files encrypted; they contain customer data. |
| Files | Product photos, prescriptions | Photos are files in the GitHub images repository (its history is the backup; clone it now and then). Prescriptions are in D1 (`stored_files`), so every database backup includes them. Prescriptions are never deleted automatically: agree a retention period with your advisor. |

Restore drill (do this once before launch):
1. Create a scratch D1 database.
2. Run `npx wrangler d1 execute <scratch> --remote --file backups/<file>.sql`.
3. Point a staging Worker at it and open the admin panel.

## 11. Rollback

- **Code:** `npx wrangler deployments list --env production`, then `npx wrangler rollback <version-id> --env production`. Static assets roll back with the Worker version.
- **Schema:**
  - Migrations are forward-only and additive. Never drop or rename a column in the same release that stops using it.
  - If a migration itself caused damage, take an export, then use D1 Time Travel to restore to the bookmark recorded just before the migration (`scripts/backup-d1.mjs` prints it).
- **Bad settings change:** every settings change is in the audit log with before/after values. Re-apply the old values in **Admin → Settings**.

## 12. Free-plan limits and how the design stays inside them

| Limit (free plan) | Design choice |
|---|---|
| Worker: 100k requests/day, 10 ms CPU per request | Static assets are served without invoking the Worker. Pages are server-light JSON. Heavy work (sends, reminders, campaigns) runs in small cron batches. |
| D1: 500 MB per database, 5M rows read and 100k rows written per day | Indexed queries, listing fields kept on the product row, card details worked out only for the cards shown, paginated admin lists ([DATA_BUDGET.md](DATA_BUDGET.md)). Photos are not in the database. |
| GitHub (photos) | Images are compressed in the browser before upload (WebP, ≤ 1.5 MB). Limits and terms in [IMAGES.md](IMAGES.md). |
| KV: 1k writes/day | Used only for OAuth grants and tokens. |
| Cron: one schedule every 10 minutes | A single trigger runs, in order: expire unpaid orders → reminders → campaign batches → outbox → housekeeping. Each step has a time budget. |

When the store outgrows these limits, the Workers Paid plan ($5/month) lifts them. No code changes are needed.

## 13. Go-live checklist

- [ ] All `REPLACE_WITH_*` placeholders are filled in. `PUBLIC_BASE_URL` is https and matches the domain.
- [ ] Migrations are applied. No demo seed is loaded.
- [ ] `APP_SECRET` is set. The owner's password is set (`scripts/staff-password.mjs`) and the owner has signed in. Staff users, roles and passwords are added.
- [ ] If you use Cloudflare Access: the application covers `/admin`, `/api/admin` and `/authorize`, with MFA enforced.
- [ ] Store profile, GSTIN, address, policies (privacy, terms, shipping, returns) and support phone are filled in **Admin → Settings**.
- [ ] Delivery zones and PIN codes are set up, with fees and minimums checked. A zone can hold leading digits (`40`, or `1` to `9` for all of India); the longest match wins.
- [ ] Razorpay is live and the webhook is delivering (check `webhook_events` or Admin → Payments).
- [ ] WhatsApp templates are approved and marked approved in the admin panel. A test message has been sent to the store number.
- [ ] Compliance gates were reviewed with your advisor (see [COMPLIANCE.md](COMPLIANCE.md)). Medicine sales and medicine messaging stay **off** until cleared.
- [ ] A backup was taken and a restore drill done.
- [ ] Turnstile is on.
