# HTTP API reference

The Worker serves three API surfaces plus webhooks and SEO routes.

| Prefix | Audience | Auth |
|---|---|---|
| `/api/store/*` | Storefront (public) | None. Order pages use a signed link `?t=` or the customer's OTP session cookie `ps_customer`. |
| `/api/admin/*` | Admin panel | Staff session cookie `ps_admin`, plus header `x-csrf-token` and a same-origin `Origin` on every write. |
| `/mcp` | AI assistants | OAuth 2.1 bearer token. See [MCP_TOOLS.md](MCP_TOOLS.md). |
| `/webhooks/*` | Razorpay, Meta | Provider signatures. |

**Conventions**
- Money is always integer **paise** (`total_paise: 84810` = ₹848.10).
- Timestamps are UTC ISO-8601 strings. The business calendar (reminders, send windows) is Asia/Kolkata.
- Phones are accepted in any common Indian format and stored as E.164 (`+919876543210`).
- Errors use `{"error": {"code", "message", "details?"}}` with these HTTP statuses:

| Code | Status |
|---|---|
| `VALIDATION_ERROR` | 400 |
| `UNAUTHORIZED` | 401 |
| `FORBIDDEN` | 403 |
| `NOT_FOUND` | 404 |
| `CONFLICT`, `INVALID_TRANSITION`, `OUT_OF_STOCK`, `APPROVAL_REQUIRED` | 409 |
| `POLICY_BLOCKED` | 422 |
| `RATE_LIMITED` | 429 |

## Storefront — `/api/store`

| Method & path | Purpose |
|---|---|
| `GET /config` | Store name, contact, WhatsApp number, policies, checkout options (COD/online), Razorpay key id, Turnstile site key. Cached for 60 s. |
| `GET /categories` | Active categories. |
| `GET /products` | Listing. Query: `q`, `category` (slug), `pet` (`dog`/`cat`/`bird`/`fish`/`small_animal`), `brand`, `min_price`, `max_price` (paise), `in_stock`, `sort` = `popular`\|`newest`\|`price_asc`\|`price_desc`\|`name`, `page`, `limit` (≤ 48). Returns `{items, page, has_more}`. |
| `GET /facets` | Filter options (pets, brands, price range) for the current query. |
| `GET /products/:slug` | Product detail: variants (price, MRP, availability state, max quantity), images, medicine class notices, related products. Regulated products return 404 while regulated sales are off. |
| `GET /pincode/:pin` | Delivery availability for a PIN: zone, fee, free-delivery threshold, minimum order, COD allowed, windows. |
| `POST /cart/quote` | Body `{items:[{variant_id, quantity}], pincode?, fulfillment?: "delivery"\|"pickup", coupon_code?}`. Returns server-priced lines, discount, tax (GST-inclusive), delivery fee, total, `cod_available`, per-line errors, and `valid`. `gift` is the free gift the order gets (not in `lines` or any total) and `gift_next` the nearest one it could reach. |
| `POST /visit` | Counts a visit by PIN code, only when no active delivery zone covers it. Body `{}` (area estimated from the connection) or `{pincode}` (entered by the customer). Always answers 204. |
| `POST /checkout` | Places an order (see below). Status 201, or 200 for an idempotent replay. |
| `POST /orders/:number/pay` | Creates or reuses a Razorpay order for a `pending_payment` order. Needs `?t=` or a session. |
| `POST /payments/razorpay/verify` | Body `{razorpay_order_id, razorpay_payment_id, razorpay_signature}` from Checkout. Verifies the signature, re-fetches the payment and confirms the order. |
| `GET /orders/:number` | Order tracking view (masked phone, items, totals, status timeline, payment state, `rx_review_status`, `prescriptions_uploaded`). Needs `?t=<signed>` or a session that owns the order. |
| `POST /orders/:number/prescription` | Multipart `file`: JPEG/PNG/WebP/PDF, ≤ 1.8 MB, content-sniffed. Only while the prescription review is pending, at most 5 uploads per order. Stored privately in D1 (`stored_files`). |
| `POST /otp/request` | Body `{phone, turnstile_token?}`. Sends a WhatsApp login code to known customers. The response is the same for unknown numbers. Limits: 3 per phone per 15 min, 10 per IP per hour. In non-production without an OTP template the response includes `dev_code`. |
| `POST /otp/verify` | Body `{phone, code}`. Sets the `ps_customer` cookie (7 days, HttpOnly, scoped to `/api/store`). 5 attempts per code. |
| `GET /me` | Signed-in customer: name, masked phone, order history with signed links, current consents. Returns `{customer: null}` if not signed in. |
| `POST /me/logout` | Ends the customer session. |
| `GET /preferences` / `POST /preferences` | Notification preferences via a signed `?t=` link (sent in WhatsApp messages) or the session. POST body `{order_updates?, reminders?, marketing?}`. Each change is written to the consent ledger with source `preference_link`. |

### Checkout body

```json
{
  "items": [{ "variant_id": 1, "quantity": 2 }],
  "customer": { "name": "Asha Verma", "phone": "98765 43210", "email": "" },
  "fulfillment": "delivery",
  "address": { "line1": "12 MG Road", "line2": "", "landmark": "Near park", "city": "New Delhi", "state": "Delhi", "pincode": "110001" },
  "payment_method": "cod",
  "coupon_code": "WELCOME10",
  "consents": { "order_updates": true, "reminders": false, "marketing": false },
  "customer_note": "Ring the bell",
  "idempotency_key": "chk-2b7e9c0f1a6d",
  "expected_total_paise": 84810,
  "turnstile_token": "…"
}
```

The response includes `{order_number, status, total_paise, payment_method, duplicate, order_url, payment?}`. `order_url` is the signed tracking link. For `razorpay`, `payment` contains `{key_id, razorpay_order_id, amount, currency, name, prefill}` to open Razorpay Checkout.

Behaviour:
- **Idempotency.** Re-sending the same `idempotency_key` returns the same order.
- **Price change.** If `expected_total_paise` no longer matches, the order is refused with `CONFLICT`.
- **Stock.** Stock is reserved atomically and can never oversell. When the last units are contested, the losers get `OUT_OF_STOCK`.
- **Prescription items.** The order waits in `placed` with `rx_review_status: "pending"` until it is reviewed.

## Admin — `/api/admin`

| Method & path | Purpose |
|---|---|
| `GET /auth/session` | Current staff user, role, permissions and CSRF token. Returns 401 with the available login methods if not signed in. A valid Cloudflare Access JWT (`Cf-Access-Jwt-Assertion` header or `CF_Authorization` cookie) is exchanged for a session automatically. |
| `POST /auth/login` | Body `{email, password}`. Same-origin `Origin` header required. Returns `{user, csrf}` and sets the session cookie. Wrong email or password: 401 with one message for both. Five wrong passwords lock the account for 15 minutes; 20 failures from one address in 15 minutes return 429. |
| `POST /auth/password` | Signed in. Body `{current, password}`: change your own password (`current` is not needed if you have none yet). Your other sessions are signed out. |
| `POST /users/:id/password` | Owner only (`users:manage`). Body `{password}`: set or reset another staff member's password; signs them out everywhere. Not available over MCP. |
| `POST /auth/logout` | Ends the session. |
| `GET /ops` | List of operations with titles, descriptions and permissions. |
| `POST /op/:name` | **Runs a business operation.** Body = the op's input, as JSON. Returns `{result}`. These are the same operations exposed over MCP; arguments are listed in [MCP_TOOLS.md](MCP_TOOLS.md). Admin-only ops (`decide_approval`, `list_approvals`, `upsert_user`, `delete_user`, `list_users`, `list_mcp_grants`, `revoke_mcp_grant`, `duplicate_product`, `reminder_action`, `erase_customer`, …) are available here only. |
| `POST /products/:id/photo-files` | Multipart `file` (JPEG/PNG/WebP/AVIF ≤ 1.5 MB) and `kind` (`photo` or `description`) → stored on GitHub as a blob, no commit yet. Returns `{result: {path, sha}}`. Send all of a save's files, then call the `commit_product_photos` op once (`{product_id, files: [{path, sha, alt}]}`, at most 20): it adds them in one commit and the photos to the product, which stores the end of each link (`<id>/<name>.webp`); the API sends the full `raw.githubusercontent.com` link ([IMAGES.md](IMAGES.md)). |
| `POST /categories/images` | Multipart `file`, same rules → uploaded to `products/categories/` in the images repository. Returns `{result: {url}}`; pass that `url` as `image_url` to `manage_category`, which stores it short (`categories/<name>.webp`). |
| `GET /export/:kind.csv` | CSV export: `products`, `stock`, `customers`, `orders`, `sales`, `campaign` (with `?campaign_id=`). Contact details are masked unless you hold `customers:pii`. Cells are neutralised against spreadsheet formula injection. Every export is audited. |
| `POST /import/:kind` | `products` or `customers`. Body `{csv, mode: "preview"\|"apply"}`. Preview returns per-row actions and errors without writing. Consent is never imported. |
| `POST /orders/:id/prescription` | Staff upload of a prescription received in store or on WhatsApp. |
| `GET /prescriptions/:id` | Streams a prescription file to `rx:review` holders. Every view is audited. |
| `GET /orders/:id/invoice` | Printable GST tax invoice (HTML). |

## Webhooks — `/webhooks`

| Method & path | Purpose |
|---|---|
| `POST /razorpay` | Razorpay events. Verified with `X-Razorpay-Signature` (HMAC-SHA256, webhook secret) and de-duplicated by event id. The payment is re-fetched before the order changes. |
| `GET /whatsapp` | Meta webhook verification (`hub.verify_token` must equal `WA_VERIFY_TOKEN`). |
| `POST /whatsapp` | Delivery statuses and inbound messages. Verified with `X-Hub-Signature-256` (app secret) and de-duplicated per message/status. Inbound `STOP`, `STOP PROMO`, `STOP REMINDERS` and `START` update consent immediately. |
| `POST /whatsapp/simulate` | **Development only** (mock provider). Body `{phone, text}` simulates an inbound message. |

## OAuth / MCP discovery

| Path | Purpose |
|---|---|
| `GET /.well-known/oauth-authorization-server` | Authorization-server metadata (PKCE S256, dynamic registration, scopes). |
| `GET /.well-known/oauth-protected-resource/mcp` | Protected-resource metadata for `/mcp`. |
| `POST /oauth/register` | Dynamic client registration (RFC 7591). |
| `GET /authorize`, `POST /authorize` | Consent screen for signed-in staff. Only scopes the staff role can use are offered. |
| `POST /oauth/token` | Code exchange (PKCE) and refresh. |
| `POST /mcp` | JSON-RPC 2.0 over Streamable HTTP (`initialize`, `ping`, `tools/list`, `tools/call`). Foreign `Origin` headers are refused. |

## SEO and media

| Path | Purpose |
|---|---|
| `GET /c/:slug` | Category page: the SPA shell with server-injected title, description, canonical URL (without filters), breadcrumb and product-list JSON-LD. Unknown category: 404. |
| `GET /product/:slug` (`/p/:slug` redirects here) | The SPA shell with server-injected title, description, Open Graph tags, canonical URL and Product JSON-LD (price in INR, availability). |
| `GET /sitemap.xml`, `GET /robots.txt` | Generated from published, non-regulated products and categories. `/admin`, `/api`, `/order` and `/account` are disallowed in production. Non-production environments disallow everything. |
| `GET /media/*` | Older product photos still kept in D1 (`stored_files`, public area only), edge-cached and immutable. New photos are on GitHub. |
| `GET /api/health` | `{ok, env}`. |
