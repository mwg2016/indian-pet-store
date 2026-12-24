# Open questions

Items that depend on the client or the owner. Until they are answered, the code uses clearly marked placeholders such as `[Store name]`. Nothing here is guessed: no legal, tax, pricing or compliance facts are invented.

## Needed to finish Phase 0
| # | Question | Why | Owner |
|---|---|---|---|
| 0.1 | Log Wrangler in to the **owner's** Cloudflare account (`npx wrangler login`) and confirm the account is on the Workers **Free** plan | Deploy the spike and measure real CPU time | Owner |
| 0.2 | Is there a domain on this Cloudflare account to use now, or should the spike use `*.workers.dev`? | One-domain routing (`/api/*` → API Worker) needs a zone. On workers.dev the spike uses two origins and a one-origin CORS allowance | Owner |
| 0.3 | An app built on Vite, React and a single Hono Worker already exists in this repo, with most SRS features done and tested. Should we port it into this monorepo or rewrite? | Porting saves work: services → `packages/core`, SQL → Drizzle, React pages → Next.js. The decision changes the Phase 1–6 plan | Owner |

## Business and branding
| # | Question | SRS |
|---|---|---|
| B1 | Store name, logo, colours, contact phone/WhatsApp number, address | §1, §10.2 |
| B2 | Production domain | §9 |
| B3 | Delivery zones: PIN codes or areas, fee, free-delivery threshold, minimum order, COD per zone, delivery windows, pickup address | §4.1 |
| B4 | Policies text: privacy, terms, shipping, returns and refunds | §2 |

## Tax
| # | Question | SRS |
|---|---|---|
| T1 | GSTIN, and the HSN code and GST rate for each product category. Confirm with the store's accountant | §3.1, §10.2 |
| T2 | Are prices shown GST-inclusive? Required invoice format | §4.1 |

## Medicine and compliance (launch gate: regulated sales stay OFF until answered)
| # | Question | SRS |
|---|---|---|
| C1 | Which product types may be sold, under which licence or registration in the operating state | §7 |
| C2 | Classification of each medicine SKU by a qualified compliance professional | §3.1, §7 |
| C3 | Prescription review: who reviews, and before payment or before fulfilment | §3.1 |
| C4 | Retention periods for orders, prescriptions, consent records and messages (advisor) | §3.2, §7 |
| C5 | Written WhatsApp category and template eligibility before any medicine-related message | §7 |

## WhatsApp (Meta Cloud API)
| # | Question | SRS |
|---|---|---|
| W1 | Business-owned Meta Business Portfolio, WABA, phone number and billing | §6 |
| W2 | Approved templates (names, languages, variables): order confirmation, status, payment/COD, reminders, offers, OTP | §6 |
| W3 | Monthly messaging budget cap, and the current INR rate card | §6.1 |

## Payments
| # | Question | SRS |
|---|---|---|
| P1 | Razorpay account approval, plus test and live keys and webhook secret, stored as Worker secrets only | §4.2 |
| P2 | Is COD allowed, and in which zones? | §4.2 |

## Platform costs (need approval before enabling)
| # | Question | Notes |
|---|---|---|
| X1 | Enabling **R2** (product images and private documents) may need a payment method on file. The docs don't say. Free allowance: 10 GB-month, 1M writes and 10M reads per month | §9, docs/limits.md |
| X2 | Cloudflare Access (Zero Trust Free, $0, 50 users) for admin sign-in with MFA. Which identity provider: Google Workspace, Microsoft or GitHub? Staff email list? | §10.3 |
| X3 | GitHub repository owner (client-owned) for CI/CD with GitHub Actions | §9, §11.1 |
