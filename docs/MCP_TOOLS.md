# MCP tool reference

> Generated from `src/worker/ops/index.ts` by `npm run docs:mcp`. Do not edit by hand.

The MCP server at `/mcp` exposes **77 tools**. A client only sees the tools allowed by the signed-in staff member's role **and** the scopes granted on the consent screen. Every write tool also accepts an optional `idempotency_key` (string, ≤ 80 chars); repeating a call with the same key returns the first result instead of acting twice.

Tools marked **approval** never act on their own: they return a preview and an approval request that a person must approve in the admin panel (Approvals). This applies to refunds, campaign sends, customer merges, bulk archive and sensitive settings.

## Scopes

| Scope | What it allows | Permissions |
|---|---|---|
| `catalog.read` | Read products, categories and stock | `catalog:read` |
| `catalog.write` | Create/edit products, variants and adjust stock | `catalog:write`, `inventory:write` |
| `customers.read` | Read customers, tags and groups (contact details masked) | `customers:read` |
| `customers.pii` | See full phone numbers and addresses | `customers:pii` |
| `customers.write` | Create/edit customers, tags, groups, merge (with approval) | `customers:write`, `customers:merge`, `segments:write` |
| `orders.read` | Read orders and payments | `orders:read`, `payments:read` |
| `orders.write` | Create orders, change status, record COD, request refunds | `orders:write`, `payments:write`, `refunds:request`, `refunds:approve` |
| `discounts.read` | Read discounts | `discounts:read` |
| `discounts.write` | Create/edit/disable discounts | `discounts:write` |
| `reminders.read` | Read replenishment reminders | `reminders:read` |
| `reminders.write` | Create/reschedule/cancel reminders | `reminders:write` |
| `whatsapp.read` | Read WhatsApp templates, conversations and campaign reports | `messages:read`, `campaigns:read` |
| `whatsapp.write` | Send permitted replies, draft campaigns, request campaign sends (with approval) | `messages:send`, `campaigns:write`, `campaigns:confirm`, `segments:write` |
| `reports.read` | Read sales/inventory/customer reports, delivery zones, settings and audit log | `reports:read`, `audit:read`, `settings:read`, `delivery:read` |
| `settings.write` | Change delivery zones and non-secret store settings | `settings:write`, `delivery:write` |

Which roles can use which tools (role ∩ all scopes granted):

| Role | Tools available |
|---|---|
| owner | 75 of 77 |
| admin | 75 of 77 |
| operations | 59 of 77 |
| marketing | 37 of 77 |

## Catalog

### `list_products` — List products

Search and filter products (by name/brand/SKU, status, category, pet type, medicine class, availability) with pagination. Prices are in paise.

*read-only* · needs `catalog:read` (scope: `catalog.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `q` | string |  | Search name, brand, tags or SKU |
| `status` | `draft` \| `published` \| `archived` \| `any` |  |  |
| `category_id` | integer |  |  |
| `pet_type` | `dog` \| `cat` \| `bird` \| `fish` \| `small_animal` \| `all` |  |  |
| `brand` | string |  |  |
| `medicine_class` | `ordinary` \| `otc` \| `prescription` \| `restricted` \| `unclassified` |  |  |
| `in_stock` | boolean |  |  |
| `sort` | `newest` \| `name` \| `price_asc` \| `price_desc` |  |  |
| `page` | integer |  |  |
| `limit` | integer |  |  |

### `get_product` — Get product

Full product detail: variants (SKU, MRP, price, stock on hand/reserved/available, expiry), images and reminder rules. Look up by id, slug or SKU.

*read-only* · needs `catalog:read` (scope: `catalog.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `id` | integer |  |  |
| `slug` | string |  |  |
| `sku` | string |  |  |

### `create_product` — Create product

Create a product (as draft) with optional variants. Money in paise, GST in basis points. Regulated medicine classes stay unpublishable until compliance approval.

*write* · needs `catalog:write` (scope: `catalog.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `name` | string | yes |  |
| `slug` | string |  |  |
| `brand` | string \| null |  |  |
| `category_id` | integer \| null |  |  |
| `pet_type` | `dog` \| `cat` \| `bird` \| `fish` \| `small_animal` \| `all` |  |  |
| `description` | string \| null |  | HTML (headings, bold, lists, tables, links, images, YouTube) or plain text. Unsafe markup is removed when saved. |
| `tags` | string[] |  |  |
| `medicine_class` | `ordinary` \| `otc` \| `prescription` \| `restricted` \| `unclassified` |  | ordinary = food/supplies. Any other class is a regulated item, blocked until compliance clears it. |
| `storage_instructions` | string \| null |  |  |
| `manufacturer` | string \| null |  | Manufacturer as printed on the pack (name, address, licence number). Shown in the product's details table. |
| `hsn_code` | string \| null |  |  |
| `tax_rate_bp` | integer |  | GST in basis points, e.g. 1800 = 18% |
| `variants` | object[] |  |  |
| `publish` | boolean |  | Publish immediately if allowed |

### `update_product` — Update product

Edit product fields (name, brand, category, pet type, description, tags, medicine class, storage, HSN, GST). Use manage_variants for prices/SKUs and adjust_inventory for stock.

*write* · needs `catalog:write` (scope: `catalog.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `product_id` | integer | yes |  |
| `patch` | object | yes |  |

### `archive_product` — Publish / unpublish / archive product

Change a product's status: publish, unpublish (back to draft), archive or unarchive.

*write* · needs `catalog:write` (scope: `catalog.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `product_id` | integer | yes |  |
| `action` | `archive` \| `unarchive` \| `publish` \| `unpublish` |  |  |

### `delete_product` — Delete product

Delete a product for good: its sizes, photos, stock batches and history. Refused for a product that is in any order (archive it instead). Owner and admin only.

*write · destructive* · needs `catalog:delete` (scope: —)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `product_id` | integer | yes |  |

### `bulk_delete_products` — Bulk delete products

Delete up to 50 products for good. Products that are in an order are kept and listed with the reason (archive those). Owner and admin only.

*write · destructive* · needs `catalog:delete` (scope: —)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `product_ids` | integer[] | yes |  |

### `duplicate_product` — Duplicate product

Copy a product and its variants (new SKUs, zero stock) as a draft.

*write* · needs `catalog:write` (scope: `catalog.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `product_id` | integer | yes |  |

### `bulk_archive_products` — Bulk archive products

Archive many products. Without approval_token returns a preview + approval token; a person must approve before it runs.

*write · destructive · approval* · needs `catalog:write` (scope: `catalog.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `product_ids` | integer[] | yes |  |
| `approval_token` | string |  |  |

### `bulk_publish_products` — Bulk publish / unpublish products

Publish (show on the store) or unpublish (back to draft) up to 200 products at once, each by the same rules as publishing one. Products already in that state are left alone, archived ones are skipped, and any that may not be published (such as an unclassified medicine) come back in `failed` with the reason.

*write* · needs `catalog:write` (scope: `catalog.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `product_ids` | integer[] | yes |  |
| `action` | `publish` \| `unpublish` |  |  |

### `list_categories` — List categories

All categories with product counts.

*read-only* · needs `catalog:read` (scope: `catalog.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `include_inactive` | boolean |  |  |

### `manage_category` — Create/update/(de)activate category

Create, update, deactivate or activate a category.

*write* · needs `catalog:write` (scope: `catalog.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `action` | `create` \| `update` \| `deactivate` \| `activate` | yes |  |
| `id` | integer |  |  |
| `name` | string |  |  |
| `slug` | string |  |  |
| `description` | string \| null |  |  |
| `parent_id` | integer \| null |  |  |
| `image_url` | string \| null |  |  |
| `sort_order` | integer |  |  |

### `manage_variants` — Manage variants

Create, update (price/MRP/title/barcode/threshold), deactivate or activate a variant (pack size/SKU). Stock changes go through adjust_inventory.

*write* · needs `catalog:write` (scope: `catalog.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `action` | `create` \| `update` \| `deactivate` \| `activate` | yes |  |
| `product_id` | integer |  |  |
| `variant_id` | integer |  |  |
| `data` | object |  |  |

### `set_reminder_rule` — Set replenishment reminder rule

Enable/disable replenishment reminders for a product or a specific variant: expected duration (days), lead days, repeat allowed, template. Medicine reminders remain internal-only.

*write* · needs `catalog:write` (scope: `catalog.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `product_id` | integer | yes |  |
| `variant_id` | integer \| null |  |  |
| `is_enabled` | boolean | yes |  |
| `duration_days` | integer | yes | Expected consumption period, e.g. 7, 10, 30 |
| `lead_days` | integer |  |  |
| `repeat_allowed` | boolean |  |  |
| `template_name` | string \| null |  |  |

### `adjust_inventory` — Adjust inventory

Add or remove stock for a SKU with a reason (receive, adjustment, damage, expiry, correction, return); optional batch/lot with expiry. Cannot go negative or below reserved stock.

*write* · needs `inventory:write` (scope: `catalog.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `variant_id` | integer |  |  |
| `sku` | string |  |  |
| `delta` | integer | yes | Positive to add stock, negative to remove |
| `reason` | `receive` \| `adjustment` \| `damage` \| `expiry` \| `correction` \| `return` | yes |  |
| `note` | string |  |  |
| `batch` | object |  | For 'receive': record a batch/lot with expiry (medicine, food) |

### `get_low_stock` — Low stock & expiry warnings

Variants that are out of stock, below their low-stock threshold, expired or expiring within 30 days.

*read-only* · needs `catalog:read` (scope: `catalog.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `limit` | integer |  |  |

### `list_inventory_movements` — Inventory movement history

Stock movements (reserve, commit, release, adjustments) newest first.

*read-only* · needs `catalog:read` (scope: `catalog.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `variant_id` | integer |  |  |
| `page` | integer |  |  |
| `limit` | integer |  |  |

### `list_batches` — Inventory batches

Batches/lots for a variant with expiry dates.

*read-only* · needs `catalog:read` (scope: `catalog.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `variant_id` | integer | yes |  |

### `update_product_image` — Set photo alt text

Set a product photo's alt text (what screen readers read out; empty = the product name). Up to 200 characters.

*write* · needs `catalog:write` (scope: `catalog.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `image_id` | integer | yes |  |
| `alt` | string | yes |  |

## Customers

### `list_customers` — List customers

Search customers by name/phone/email, tag, group or segment filters. Phone/email are masked unless the caller has the customers.pii scope.

*read-only* · needs `customers:read` (scope: `customers.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `q` | string |  | Name, phone (any format) or email |
| `tag` | string |  |  |
| `group_id` | integer |  |  |
| `segment` | object |  |  |
| `sort` | `recent` \| `name` \| `top_spend` \| `last_order` |  |  |
| `page` | integer |  |  |
| `limit` | integer |  |  |

### `get_customer` — Get customer

Customer profile: addresses, pets, tags, groups, consent state, recent orders and reminders. Look up by id or phone.

*read-only* · needs `customers:read` (scope: `customers.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `id` | integer |  |  |
| `phone` | string |  |  |

### `create_customer` — Create customer

Create a customer from mobile number + name (email, address, tags optional). Searches first: if the normalized number exists, the existing customer is returned instead of a duplicate.

*write* · needs `customers:write` (scope: `customers.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `phone` | string | yes | Indian mobile number; normalized to +91XXXXXXXXXX |
| `name` | string | yes |  |
| `email` | string \| null |  |  |
| `notes` | string \| null |  |  |
| `address` | object |  |  |
| `tags` | string[] |  |  |

### `update_customer` — Update customer

Edit name, email, notes; changing the phone number requires phone_change_verified=true and fails if another customer has it (use merge_customers).

*write* · needs `customers:write` (scope: `customers.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `customer_id` | integer | yes |  |
| `patch` | object | yes |  |

### `add_customer_address` — Add customer address

Add a delivery address to a customer.

*write* · needs `customers:write` (scope: `customers.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `customer_id` | integer | yes |  |
| `address` | object | yes |  |
| `make_default` | boolean |  |  |

### `manage_pet` — Add/remove pet profile

Optional pet profiles (name, species, age range). No medical history.

*write* · needs `customers:write` (scope: `customers.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `customer_id` | integer | yes |  |
| `action` | `add` \| `update` \| `remove` | yes |  |
| `pet_id` | integer |  | Required for update/remove |
| `name` | string |  |  |
| `species` | `dog` \| `cat` \| `bird` \| `fish` \| `small_animal` \| `other` |  |  |
| `age_range` | string \| null |  |  |
| `breed` | string \| null |  |  |
| `birth_date` | string \| null |  |  |
| `weight_kg` | number \| null |  |  |
| `notes` | string \| null |  | Diet, allergies, vet — no medical records |

### `merge_customers` — Merge duplicate customers

mode=preview shows what moves and returns an approval token; mode=confirm with that token merges (after human approval). Orders, addresses, pets, tags, groups and reminders move to keep_id.

*write · destructive · approval* · needs `customers:merge` (scope: `customers.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `keep_id` | integer | yes |  |
| `merge_id` | integer | yes |  |
| `mode` | `preview` \| `confirm` | yes |  |
| `approval_token` | string |  |  |
| `approval_id` | integer |  |  |

### `manage_tags` — Add/remove customer tags

Add and/or remove tags on one or more customers.

*write* · needs `customers:write` (scope: `customers.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `customer_ids` | integer[] | yes |  |
| `add` | string[] |  |  |
| `remove` | string[] |  |  |

### `manage_groups` — Manage customer groups

List, create, rename or delete manual groups (e.g. dog owners) and add/remove members.

*write* · needs `customers:write` (scope: `customers.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `action` | `list` \| `create` \| `rename` \| `delete` \| `add_members` \| `remove_members` | yes |  |
| `group_id` | integer |  |  |
| `name` | string |  |  |
| `description` | string \| null |  |  |
| `customer_ids` | integer[] |  |  |

### `preview_segment` — Preview segment

Count customers matching segment filters (category purchased, last order date, location, order value, tags, groups) and how many have marketing consent.

*read-only* · needs `customers:read` (scope: `customers.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `tags_any` | string[] |  |  |
| `group_ids` | integer[] |  |  |
| `pet_species` | string[] |  |  |
| `purchased_category_ids` | integer[] |  |  |
| `purchased_product_ids` | integer[] |  |  |
| `last_order_after` | string |  | ISO date |
| `last_order_before` | string |  |  |
| `min_order_count` | integer |  |  |
| `min_total_spent_paise` | integer |  |  |
| `pincodes` | string[] |  |  |
| `city` | string |  |  |
| `consent` | `order_updates` \| `reminders` \| `marketing` |  | Only customers who currently consent to this category |

### `list_segments` — List saved segments

Saved customer filters.

*read-only* · needs `customers:read` (scope: `customers.read`)

_No arguments._

### `save_segment` — Save segment

Create, update or delete a saved filter.

*write* · needs `segments:write` (scope: `customers.write` or `whatsapp.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `id` | integer |  |  |
| `name` | string | yes |  |
| `filter` | object | yes |  |
| `delete` | boolean |  |  |

### `update_notification_preferences` — Record notification opt-out

Record a customer's notification choice with evidence. Over MCP only opt-OUTs are accepted; consent is never fabricated — opt-ins come from the customer (checkout, preference link, WhatsApp START).

*write* · needs `customers:write` (scope: `customers.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `customer_id` | integer | yes |  |
| `order_updates` | boolean |  |  |
| `reminders` | boolean |  |  |
| `marketing` | boolean |  |  |
| `evidence` | string | yes | How the customer expressed this choice, e.g. 'Customer asked on phone call 22 Dec to stop promotions'. Required: consent is never fabricated. |

## Orders

### `list_orders` — List orders

Search/filter orders by status, payment, source, date range, customer, COD outstanding or pending prescription review.

*read-only* · needs `orders:read` (scope: `orders.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `q` | string |  | Order number, customer name or phone |
| `status` | `pending_payment` \| `placed` \| `confirmed` \| `processing` \| `out_for_delivery` \| `delivered` \| `completed` \| `cancelled` \| `return_requested` \| `returned` |  |  |
| `statuses` | string[] |  |  |
| `payment_status` | string |  |  |
| `payment_method` | string |  |  |
| `source` | string |  |  |
| `customer_id` | integer |  |  |
| `from` | string |  | ISO date/time (inclusive) |
| `to` | string |  |  |
| `cod_outstanding` | boolean |  |  |
| `rx_pending` | boolean |  |  |
| `page` | integer |  |  |
| `limit` | integer |  |  |

### `get_order` — Get order

Order detail: items (snapshots), totals, customer, address, status timeline, notes, payments, refunds, allowed next statuses and version (for optimistic locking).

*read-only* · needs `orders:read` (scope: `orders.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `order_id` | integer |  |  |
| `order_number` | string |  |  |

### `create_order` — Create order (phone/walk-in)

Create an order for a customer (by customer_id or name+phone) using the same pricing, stock reservation, discount and delivery validation as the website.

*write* · needs `orders:write` (scope: `orders.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `customer_id` | integer |  |  |
| `customer` | object |  |  |
| `items` | object[] | yes |  |
| `fulfillment` | `delivery` \| `pickup` |  |  |
| `address` | object |  |  |
| `payment_method` | `cod` \| `cash` \| `upi_manual` \| `card_manual` \| `razorpay` |  |  |
| `mark_paid` | boolean |  | Walk-in: payment already collected in full (cash/UPI/card) |
| `coupon_code` | string \| null |  |  |
| `customer_note` | string \| null |  |  |
| `source` | `phone` \| `walkin` \| `admin` |  |  |
| `order_updates_consent_evidence` | string |  | Admin UI only: how the customer agreed to WhatsApp order updates (e.g. 'agreed on phone call') |
| `idempotency_key` | string |  |  |

### `update_order_status` — Update order status

Move an order through placed → confirmed → processing → out_for_delivery → delivered → completed (for store-pickup orders out_for_delivery means ready for pickup and delivered means collected; they may go to delivered any time after confirmation), or cancel / return. Invalid transitions are refused; stock is committed/released exactly once; permitted WhatsApp updates are queued once per event.

*write* · needs `orders:write` (scope: `orders.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `order_id` | integer |  |  |
| `order_number` | string |  |  |
| `to_status` | `pending_payment` \| `placed` \| `confirmed` \| `processing` \| `out_for_delivery` \| `delivered` \| `completed` \| `cancelled` \| `return_requested` \| `returned` | yes |  |
| `note` | string |  |  |
| `restock` | boolean |  | On cancel after confirmation / on return: put items back into sellable stock (default true for cancel, false for return) |
| `expected_version` | integer |  | Optimistic lock from get_order; refused if the order changed since |

### `add_order_note` — Add internal order note

Add an internal (staff-only) note to an order.

*write* · needs `orders:write` (scope: `orders.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `order_id` | integer |  |  |
| `order_number` | string |  |  |
| `note` | string | yes |  |

### `update_delivery_info` — Update delivery details

Set tracking number, driver name/phone or estimated window.

*write* · needs `orders:write` (scope: `orders.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `order_id` | integer |  |  |
| `order_number` | string |  |  |
| `tracking_number` | string \| null |  |  |
| `driver_name` | string \| null |  |  |
| `driver_phone` | string \| null |  |  |
| `estimated_window` | string \| null |  |  |

### `record_cod_collection` — Record COD collection

Record cash/UPI/card collected on delivery for a COD or manual-payment order (amount in paise). Cannot exceed the outstanding balance.

*write* · needs `payments:write` (scope: `orders.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `order_id` | integer |  |  |
| `order_number` | string |  |  |
| `amount_paise` | integer | yes |  |
| `method` | `cash` \| `upi` \| `card` |  |  |
| `collected_at` | string |  |  |
| `note` | string |  |  |

### `preview_refund` — Preview refund

Validate a refund (amount ≤ paid − refunded) and return an immutable preview + approval token. Nothing is refunded yet.

*write · approval* · needs `refunds:request` (scope: `orders.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `order_id` | integer |  |  |
| `order_number` | string |  |  |
| `amount_paise` | integer |  | Defaults to the full refundable amount |
| `reason` | string | yes |  |

### `confirm_refund` — Confirm refund (owner approval)

Execute a previewed refund exactly once. Requires owner/admin approval of the preview in the admin panel (Approvals) unless the owner enabled client confirmation.

*write · destructive · approval* · needs `refunds:approve` (scope: `orders.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `approval_token` | string |  |  |
| `approval_id` | integer |  |  |

### `list_payments` — List payments

Payments (Razorpay, COD collections) with filters.

*read-only* · needs `payments:read` (scope: `orders.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `order_id` | integer |  |  |
| `provider` | string |  |  |
| `status` | string |  |  |
| `from` | string |  | ISO date-time, inclusive |
| `to` | string |  | ISO date-time, exclusive |
| `page` | integer |  |  |
| `limit` | integer |  |  |

## Discounts

### `list_discounts` — List discounts

Coupon codes and automatic discounts with usage.

*read-only* · needs `discounts:read` (scope: `discounts.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `active_only` | boolean |  |  |

### `create_discount` — Create discount

Percent (basis points) or fixed (paise) discount; coupon or automatic; dates, min order, product/category/group eligibility, usage caps, stacking. With gift_variant_id: a free gift on orders above min_order_paise. Regulated items excluded by default.

*write* · needs `discounts:write` (scope: `discounts.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `code` | string \| null |  | Coupon code; omit for an automatic discount |
| `name` | string | yes |  |
| `type` | `percent` \| `fixed` | yes |  |
| `value` | integer | yes | percent: basis points (1000 = 10%); fixed: paise |
| `max_discount_paise` | integer \| null |  |  |
| `min_order_paise` | integer |  |  |
| `starts_at` | string \| null |  |  |
| `ends_at` | string \| null |  |  |
| `is_automatic` | boolean |  |  |
| `is_active` | boolean |  |  |
| `stackable` | boolean |  |  |
| `usage_limit` | integer \| null |  |  |
| `per_customer_limit` | integer \| null |  |  |
| `eligibility` | object |  |  |
| `exclude_regulated` | boolean |  | Never discount regulated medicine lines (recommended) |
| `gift_variant_id` | integer \| null |  | Makes this a free gift: one unit of this variant is added to the order at Rs 0 when the conditions match. Needs is_automatic; type and value are ignored (send fixed, 1) |

### `update_discount` — Update discount

Edit a discount.

*write* · needs `discounts:write` (scope: `discounts.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `discount_id` | integer | yes |  |
| `patch` | object | yes |  |

### `disable_discount` — Disable discount

Deactivate a discount immediately.

*write* · needs `discounts:write` (scope: `discounts.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `discount_id` | integer | yes |  |

## Reminders

### `list_reminders` — List reminders

Replenishment reminders filtered by status (scheduled, due, queued, sent, failed, cancelled, internal_review…), customer, product or date.

*read-only* · needs `reminders:read` (scope: `reminders.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `status` | `scheduled` \| `queued` \| `sent` \| `failed` \| `cancelled` \| `paused` \| `superseded` \| `skipped` \| `due` \| `internal_review` |  |  |
| `customer_id` | integer |  |  |
| `variant_id` | integer |  |  |
| `due_before` | string |  |  |
| `due_after` | string |  |  |
| `page` | integer |  |  |
| `limit` | integer |  |  |

### `create_reminder` — Create reminder

Create a replenishment reminder for a customer and SKU. Only for customers who opted in to reminders. Due = delivered date + duration − lead days (IST).

*write* · needs `reminders:write` (scope: `reminders.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `customer_id` | integer | yes |  |
| `variant_id` | integer | yes |  |
| `order_id` | integer |  |  |
| `delivered_date` | string |  | IST date the item was delivered; defaults to today |
| `duration_days` | integer |  |  |
| `lead_days` | integer |  |  |
| `due_date` | string |  | Override: IST date to send |

### `reschedule_reminder` — Reschedule reminder

Move a reminder to a new IST date.

*write* · needs `reminders:write` (scope: `reminders.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `reminder_id` | integer | yes |  |
| `due_date` | string | yes |  |
| `reason` | string |  |  |

### `cancel_reminder` — Cancel reminder

Cancel a pending reminder (also suppresses a queued send).

*write* · needs `reminders:write` (scope: `reminders.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `reminder_id` | integer | yes |  |
| `reason` | string |  |  |

### `reminder_action` — Pause/resume/mark handled

Pause, resume or mark an internal-review reminder as handled.

*write* · needs `reminders:write` (scope: `reminders.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `reminder_id` | integer | yes |  |
| `action` | `reschedule` \| `pause` \| `resume` \| `cancel` \| `mark_handled` | yes |  |
| `due_date` | string |  | For reschedule: new IST date |
| `reason` | string |  |  |

### `get_reminder_stats` — Reminder stats

Counts: due now, scheduled, sent and converted in the last 30 days, failed, awaiting internal review.

*read-only* · needs `reminders:read` (scope: `reminders.read`)

_No arguments._

### `get_reminder_history` — Reminder history

Reminders with send attempts, messages, errors and audit trail for a reminder or customer.

*read-only* · needs `reminders:read` (scope: `reminders.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `reminder_id` | integer |  |  |
| `customer_id` | integer |  |  |

## Whatsapp

### `list_templates` — List WhatsApp templates

Approved WhatsApp templates (name, language, category, purpose, variables, preview).

*read-only* · needs `messages:read` (scope: `whatsapp.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `purpose` | string |  |  |
| `approved_only` | boolean |  |  |

### `list_conversations` — List WhatsApp conversations

Inbox conversations with unread counts and whether the 24h service window is open.

*read-only* · needs `messages:read` (scope: `whatsapp.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `unread_only` | boolean |  |  |
| `q` | string |  |  |
| `page` | integer |  |  |
| `limit` | integer |  |  |

### `get_conversation` — Get conversation

Message history for a conversation (or a customer's conversation). Marks it read.

*read-only* · needs `messages:read` (scope: `whatsapp.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `conversation_id` | integer |  |  |
| `customer_id` | integer |  |  |
| `mark_read` | boolean |  |  |

### `send_permitted_reply` — Send WhatsApp reply

Free-form reply, only within the 24-hour window after the customer's last message. AI clients cannot send medicine-related content.

*write* · needs `messages:send` (scope: `whatsapp.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `conversation_id` | integer | yes |  |
| `text` | string | yes |  |

### `list_campaigns` — List campaigns

Campaigns with status and counts.

*read-only* · needs `campaigns:read` (scope: `whatsapp.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `status` | string |  |  |
| `page` | integer |  |  |
| `limit` | integer |  |  |

### `get_campaign` — Get campaign

Campaign detail.

*read-only* · needs `campaigns:read` (scope: `whatsapp.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `campaign_id` | integer | yes |  |

### `draft_campaign` — Draft campaign

Create/edit a draft WhatsApp campaign: approved marketing template, audience (filters or saved segment), static variables, recipient cap and budget cap. Nothing is sent.

*write* · needs `campaigns:write` (scope: `whatsapp.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `id` | integer |  | Omit to create a new draft |
| `name` | string | yes |  |
| `template_id` | integer | yes |  |
| `audience` | object |  |  |
| `segment_id` | integer |  | Use a saved segment instead of an inline audience |
| `variables` | object |  | Static template values, e.g. {offer: '10% off dog food'}. 'name' and 'link' are filled per recipient. |
| `featured_product_ids` | integer[] |  |  |
| `recipient_cap` | integer |  |  |
| `budget_cap_paise` | integer |  | Hard spend cap (estimated) in paise |
| `scheduled_at` | string \| null |  |  |

### `preview_campaign` — Preview campaign

Eligible audience (marketing opt-ins only), suppressed count, estimated cost, sample message; returns an approval token. Still sends nothing.

*write · approval* · needs `campaigns:write` (scope: `whatsapp.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `campaign_id` | integer | yes |  |

### `test_campaign` — Send test message

Send the campaign template to the store's own number (or a staff-tagged customer).

*write* · needs `campaigns:write` (scope: `whatsapp.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `campaign_id` | integer | yes |  |
| `phone` | string |  |  |

### `confirm_campaign` — Confirm campaign send (owner approval)

Schedule a previewed campaign. Requires explicit owner/admin approval of the preview; recipients are re-checked for consent at send time and sent in bounded batches.

*write · destructive · approval* · needs `campaigns:confirm` (scope: `whatsapp.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `approval_token` | string |  |  |
| `approval_id` | integer |  |  |

### `pause_campaign` — Pause / resume / cancel campaign

Pause or cancel a sending/scheduled campaign (resume needs send approval permission).

*write* · needs `campaigns:write` (scope: `whatsapp.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `campaign_id` | integer | yes |  |
| `action` | `pause` \| `resume` \| `cancel` |  |  |

### `get_campaign_report` — Campaign report

Queued, sent, delivered, read, failed, skipped, opt-outs and estimated spend.

*read-only* · needs `campaigns:read` (scope: `whatsapp.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `campaign_id` | integer | yes |  |
| `include_recipients` | boolean |  |  |

## Reports

### `get_storage_usage` — Storage and daily usage

Database size against the plan's storage limit (DB_STORAGE_LIMIT_MB; on D1 the Free plan's 500 MB when unset, on PostgreSQL no percentage when unset), approximate row counts of the fast-growing tables, the automatic retention periods for operational data, and today's Worker requests and database rows read/written against the free plan's daily limits (`daily`, approximate, day in UTC).

*read-only* · needs `reports:read` (scope: `reports.read`)

_No arguments._

### `get_dashboard` — Dashboard

KPIs for the admin dashboard.

*read-only* · needs `reports:read` (scope: `reports.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `from` | string |  | ISO date-time, inclusive |
| `to` | string |  | ISO date-time, exclusive |

### `get_sales_summary` — Sales summary

Gross/net sales (refunds separate), orders, AOV, new vs returning, top products/categories, open pipeline, COD outstanding, payment failures for a date range (default last 30 days).

*read-only* · needs `reports:read` (scope: `reports.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `from` | string |  | ISO date-time, inclusive |
| `to` | string |  | ISO date-time, exclusive |

### `get_visitor_areas` — Visitor areas

Storefront visits per area between two IST dates. `network`: PIN code/city guessed from the internet connection (approximate, often wrong on mobile data). `entered`: PIN codes visitors typed. With orders placed for each PIN code and whether a delivery zone covers it.

*read-only* · needs `reports:read` (scope: `reports.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `from_day` | string | yes |  |
| `to_day` | string | yes |  |

### `get_inventory_report` — Inventory report

Stock totals, retail value, out-of-stock/low/expired counts and warnings.

*read-only* · needs `reports:read` (scope: `reports.read`)

_No arguments._

### `get_customer_metrics` — Customer metrics

Customer counts, repeat rate, consent totals, top customers.

*read-only* · needs `reports:read` (scope: `reports.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `from` | string |  | ISO date-time, inclusive |
| `to` | string |  | ISO date-time, exclusive |

### `get_message_spend` — WhatsApp message spend

Outbound messages by category/purpose with estimated cost (indicative rates).

*read-only* · needs `reports:read` (scope: `reports.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `from` | string |  | ISO date-time, inclusive |
| `to` | string |  | ISO date-time, exclusive |

### `get_audit_log` — Audit log

Who did what, when, from where (admin/MCP/system), with redacted before/after.

*read-only* · needs `audit:read` (scope: `reports.read`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `resource_type` | string |  |  |
| `resource_id` | string |  |  |
| `actor` | string |  |  |
| `action` | string |  |  |
| `source` | string |  |  |
| `from` | string |  | ISO date-time, inclusive |
| `to` | string |  | ISO date-time, exclusive |
| `page` | integer |  |  |
| `limit` | integer |  |  |

## Settings

### `list_delivery_zones` — List delivery zones

Serviceable PIN codes, fees, free-delivery thresholds, minimum order, COD availability, windows.

*read-only* · needs `delivery:read` (scope: `reports.read`)

_No arguments._

### `update_delivery_zone` — Create/update delivery zone

Create or update a delivery zone (omit id to create).

*write* · needs `delivery:write` (scope: `settings.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `id` | integer |  | Omit to create a new zone |
| `name` | string | yes |  |
| `pincodes` | string[] | yes | Full 6-digit PIN codes, or leading digits that cover every PIN code starting with them ("40" covers 40xxxx; "1" to "9" is all of India). When several zones match, the longest entry wins. |
| `fee_paise` | integer | yes |  |
| `free_delivery_threshold_paise` | integer \| null |  |  |
| `min_order_paise` | integer |  |  |
| `cod_available` | boolean |  |  |
| `estimated_window` | string \| null |  |  |
| `delivery_notes` | string \| null |  |  |
| `is_active` | boolean |  |  |

### `get_store_settings` — Get store settings

Non-secret store settings (profile, policies, checkout, compliance flags, messaging).

*read-only* · needs `settings:read` (scope: `reports.read`)

_No arguments._

### `update_store_settings` — Update store settings (non-secret)

Patch non-secret settings by group. Sensitive groups (compliance etc.) via MCP return an approval request; pass approval_token after the owner approves.

*write · approval* · needs `settings:write` (scope: `settings.write`)

| Argument | Type | Required | Notes |
|---|---|---|---|
| `patch` | object | yes |  |
| `approval_token` | string |  |  |
