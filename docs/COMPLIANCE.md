# Compliance controls and launch gates

This document lists the legal and policy points the platform was built around, and the switches that keep risky features **off** until someone with authority turns them on. It is not legal advice. Review every gate below with your CA or lawyer before launch, and again before you turn on medicine sales.

## 1. Gates that ship OFF

| Gate | Where | Default | What it controls |
|---|---|---|---|
| `compliance.regulated_sales_approved` | Admin → Settings → Compliance (owner only) | **off** | While off: OTC, prescription and restricted products cannot be published, and stay hidden from the storefront, search, sitemap and quotes. `unclassified` products are **always** blocked. |
| `compliance.medicine_whatsapp_cleared` | same | **off** | While off, the following are blocked: order WhatsApp messages for orders containing regulated items, medicine reminders to customers (internal-only), templates flagged for medicine, campaigns featuring regulated products, and medicine wording in AI-sent replies. |
| `compliance.rx_review_gate` | same | **on** | Prescription items put the order on hold (`placed`) until someone with `rx:review` approves an uploaded prescription. Approval is refused when no prescription is on file. |
| Template `medicine_cleared` | Admin → Templates (owner only) | off per template | A template may mention medicines only when this is ticked *and* the global flag is on. |

Turning on a gate is an owner-only "sensitive setting". From an AI client it always needs approval in Approvals. Every change is audited with before/after values.

**Medicine classes.** Every product has a class: `ordinary`, `otc`, `prescription`, `restricted` or `unclassified`. Pet medicines must not be left `unclassified`. Classify each one with your pharmacist or advisor. Selling veterinary prescription drugs (for example Schedule H) in India generally needs a drug-sale licence and a registered pharmacist. Rules for online sale of drugs are still evolving. Keep `regulated_sales_approved` off until you hold the licences and have advice. Meta's WhatsApp Commerce Policy also restricts promoting or selling prescription drugs. This is why medicine messaging is a separate gate.

## 2. Consent and personal data (DPDP Act, 2023)

**Consent capture**
- Separate purposes: `order_updates`, `reminders` and `marketing`. None is preselected at checkout. Only boxes the customer ticks are recorded.
- Ledger: every change is appended to `consent_events`. Each event records source (checkout, WhatsApp keyword, preference page, admin with written evidence), the evidence text, the actor, the time and the policy version. The current state lives in `customers.consents` (latest decision per category, pointing at its event). The ledger cannot be edited (database trigger).

**Opt-out and opt-in**
- Opt-out works everywhere and takes effect immediately:
  - WhatsApp `STOP`, `STOP PROMO`, `STOP REMINDERS`
  - the signed preference link sent in messages
  - the admin panel
- Opting out cancels queued reminders, pending outbox messages and campaign sends for that purpose.
- Opt-in by staff needs written evidence (for example "customer agreed on the phone on 3 Jan"). AI clients can never opt anyone in. CSV imports never import consent.

**Checks before sending**
- Consent, suppression, the send window and policy are re-checked at the moment of sending, not only when the message was queued.

**Data minimisation and masking**
- The storefront order page and preference page show a masked phone and first name only.
- Staff without `customers:pii`, and AI clients without the `customers.pii` scope, see masked contact details.
- CSV exports respect the same masking.

**Erasure**
- **Admin → Customer → Erase** anonymises the customer record (name, phone, email, notes), deletes addresses, pets, tags and group memberships, withdraws all consents and ends sessions. Past orders keep the name, phone and address snapshot printed on their invoices, because tax records must be retained. Purge those after your retention period.
- Merges are previewed and approved, and are fully audited.

**Access and security**
- Staff sign in with email and password (hashed with PBKDF2; accounts lock after repeated wrong passwords). Cloudflare Access can add SSO with MFA in front.
- Sessions are HttpOnly and SameSite=Strict. Writes are CSRF-protected.
- Admin actions are audited in an append-only log.

**Retention**
- Decide retention periods with your advisor (orders/invoices, prescriptions, message logs, audit logs) and record them in the privacy policy. Purging or archiving these business records is currently a manual task; see docs/DATA_BUDGET.md.
- Operational data (sent message jobs, webhook ids, OTPs, expired sessions, idempotency keys) is pruned automatically every day. Periods are listed in docs/DATA_BUDGET.md.

**Before launch**
- Publish a privacy notice (Admin → Settings → Policies) that names the purposes, the grievance contact, and how to withdraw consent.

## 3. E-commerce and consumer rules

- **Seller details.** Consumer Protection (E-Commerce) Rules, 2020: show the legal name, address, GSTIN, customer-care phone/email and grievance officer on the contact page and policies. These come from Admin → Settings → Store.
- **Pricing.** The selling price is shown with MRP, and the discount is derived from MRP. Prices include GST. Totals are always computed server-side.
- **Policies.** Return, refund, cancellation and shipping policies are published at `/policies/*` and linked at checkout.
- **Legal Metrology.** Product pages show net quantity (variant title), MRP and brand. The catalogue has no dedicated fields for manufacturer/importer name and address or country of origin. Put them in the product description until dedicated fields are added.

## 4. GST invoices

The printable invoice (Admin → Order → Invoice) carries:
- seller name, address and GSTIN
- invoice number (order number) and date
- buyer name and address
- per line: HSN, quantity, rate, discount, GST rate and amount (tax-inclusive split)
- GST by rate: taxable value with CGST + SGST (UTGST in union territories without a legislature) when the buyer's state is the store's, IGST otherwise. The store's state comes from its GSTIN, or from Admin → Settings → Store when there is none. If either state is unknown, only the total GST is shown
- totals

Check the format with your CA, especially:
- the place of supply and the CGST/SGST/IGST split, including GST on the delivery fee (not itemised)
- whether you need a separate invoice number series

## 5. Payments

- **Verification.** Razorpay payment status is trusted only from server-side signature checks plus a re-fetch of the payment. Webhooks are signature-verified and de-duplicated.
- **Refunds.** Refunds need approval by owner/admin, execute exactly once, and are audited. COD collection is recorded with collector and time.
- **Card data.** None is ever stored by this platform (Razorpay Standard Checkout).

## 6. WhatsApp Business policy

- **Templates.** Business-initiated messages use templates approved by Meta. Utility templates are used for order updates; marketing templates only go to customers with marketing consent.
- **Free-form replies.** These are only possible inside the 24-hour customer-service window. Outside it, the UI and the AI tools refuse.
- **Campaigns.** The flow is preview → test → owner confirmation, then sending in bounded batches. Campaigns honour the daily cap and the send window (default 10:00–20:00 IST), and can be paused at any time.

## 7. Evidence for auditors

- `audit_logs` records actor (staff, AI client, customer, system), source, action, resource, before/after, outcome, request id and IP. Rows cannot be edited. Viewing prescriptions and invoices is logged too.
- `order_events` keeps every status change with actor, time and note, plus staff and system notes (`kind = 'note'`). It is append-only.
- `consent_events` holds the consent ledger. It is append-only.
- `approval_requests` holds every approval: the immutable payload hash, who requested, who decided and when, and the execution result.
