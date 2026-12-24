-- Pet Care E-commerce Platform — schema for Cloudflare D1 (SQLite). Applied with `wrangler d1 migrations apply`.
-- Consolidated on 24 Dec 2026 from the PostgreSQL schema (migrations-pg/0001–0010), which it replaces.
--
-- Conventions: money = INTEGER paise; timestamps = TEXT ISO-8601 UTC ("2026-12-22T10:00:00.000Z");
-- booleans = INTEGER 0/1; JSON stored as TEXT. Audit and order history are append-only (triggers).
-- Error texts raised below are matched by mapDbError() in src/worker/lib/errors.ts: keep them.
--
-- D1 Free counts every row a query reads: lookups must use an index or a primary key (docs/DATA_BUDGET.md).
-- Sizes and photos live inside the product row (products.variants / products.images, JSON arrays). Their ids
-- carry the product id: variant/photo id = product_id * 1000 + n (n = 1..999), so the product holding a
-- variant is `id = variant_id / 1000` — one row read, no scan.

-- ───────────────────────────── Staff, roles, sessions ─────────────────────────────
CREATE TABLE roles (
  name TEXT PRIMARY KEY,                         -- owner | admin | operations | marketing
  description TEXT NOT NULL,
  permissions TEXT NOT NULL                      -- JSON array (informational; enforced in code)
);

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL REFERENCES roles(name),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  last_login_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  password_hash TEXT,                            -- PBKDF2 (lib/password.ts); NULL = no password set yet
  password_changed_at TEXT,
  failed_logins INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                           -- SHA-256 of the cookie token (raw token never stored)
  user_id INTEGER NOT NULL REFERENCES users(id),
  csrf_token TEXT NOT NULL,
  auth_method TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

-- OAuth tokens/clients live hashed+encrypted in OAUTH_KV; this records which staff user approved which MCP client.
CREATE TABLE oauth_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  grant_id TEXT,
  client_id TEXT NOT NULL,
  client_name TEXT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  scopes TEXT NOT NULL,                          -- space separated
  redirect_host TEXT,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  last_used_at TEXT
);
CREATE INDEX idx_oauth_grants_user ON oauth_grants(user_id);
CREATE INDEX idx_oauth_grants_client ON oauth_grants(client_id, user_id);

-- ───────────────────────────── Customers & consent ─────────────────────────────
-- A customer's addresses, pets, current consents, tags and groups are JSON inside the row:
--   addresses: [{id, label, name, phone_e164, line1, line2, landmark, city, state, pincode, is_default, created_at}]
--   pets:      [{id, name, species, age_range, breed, birth_date, weight_grams, notes, created_at, updated_at}]
--   consents:  {"marketing": {"granted": 1, "event_id": 42, "updated_at": "…"}, …}  (latest decision per category)
--   tags:      ["vip", …]        group_ids: [3, 5]
-- Address and pet ids are unique per customer.
CREATE TABLE customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone_e164 TEXT NOT NULL UNIQUE,               -- normalized +91XXXXXXXXXX; one record per number
  name TEXT NOT NULL,
  email TEXT,
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','merged','deleted')),
  merged_into_id INTEGER REFERENCES customers(id),
  phone_verified_at TEXT,
  order_count INTEGER NOT NULL DEFAULT 0,
  total_spent_paise INTEGER NOT NULL DEFAULT 0,
  first_order_at TEXT,
  last_order_at TEXT,
  city TEXT,
  pincode TEXT,
  source TEXT NOT NULL DEFAULT 'web',            -- web | admin | mcp | import
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  addresses TEXT NOT NULL DEFAULT '[]',
  pets TEXT NOT NULL DEFAULT '[]',
  consents TEXT NOT NULL DEFAULT '{}',
  group_ids TEXT NOT NULL DEFAULT '[]',
  CONSTRAINT customers_json_shape CHECK (
    json_type(tags) = 'array' AND json_type(addresses) = 'array' AND json_type(pets) = 'array'
    AND json_type(consents) = 'object' AND json_type(group_ids) = 'array')
);
CREATE INDEX idx_customers_name ON customers(name);
CREATE INDEX idx_customers_last_order ON customers(last_order_at);
CREATE INDEX idx_customers_pincode ON customers(pincode);

-- "groups" is an SQLite keyword, hence customer_groups. Members: customers.group_ids.
CREATE TABLE customer_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  description TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE saved_segments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  filter_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Append-only consent ledger: the evidence behind customers.consents.
CREATE TABLE consent_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  category TEXT NOT NULL CHECK (category IN ('order_updates','reminders','marketing')),
  granted INTEGER NOT NULL CHECK (granted IN (0,1)),
  source TEXT NOT NULL,                          -- checkout | preference_link | whatsapp_keyword | admin | mcp | import
  policy_version TEXT NOT NULL,
  evidence TEXT,
  actor TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_consent_events_customer ON consent_events(customer_id, category);

-- ───────────────────────────── Catalog & inventory ─────────────────────────────
CREATE TABLE categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  parent_id INTEGER REFERENCES categories(id),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  description TEXT,
  image_url TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  theme TEXT NOT NULL DEFAULT 'lilac' CHECK (theme IN ('lilac','pink','green','peach','cream'))
);

-- variants: [{id, sku, barcode, title, weight_grams, pack_size, mrp_paise, price_paise, stock_on_hand,
--             stock_reserved, low_stock_threshold, is_active, sort_order, expiry_date, created_at, updated_at}]
-- images:   [{id, url, alt, label, file_key, github_path, github_sha, sort_order, created_at}]
-- min_price_paise, in_stock, primary_image_url and search_text are filled by the triggers below.
CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  brand TEXT,
  category_id INTEGER REFERENCES categories(id),
  pet_type TEXT NOT NULL DEFAULT 'all',          -- dog | cat | bird | fish | small_animal | all
  description TEXT,
  tags TEXT NOT NULL DEFAULT '[]',               -- JSON array
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  -- Pet medicine safeguards. Anything other than 'ordinary' is a regulated item.
  medicine_class TEXT NOT NULL DEFAULT 'ordinary'
    CHECK (medicine_class IN ('ordinary','otc','prescription','restricted','unclassified')),
  storage_instructions TEXT,
  hsn_code TEXT,
  tax_rate_bp INTEGER NOT NULL DEFAULT 1800,     -- GST in basis points (1800 = 18%)
  search_text TEXT NOT NULL DEFAULT '',
  min_price_paise INTEGER NOT NULL DEFAULT 0,
  in_stock INTEGER NOT NULL DEFAULT 0,
  primary_image_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published_at TEXT,
  archived_at TEXT,
  subtitle TEXT,
  ingredients TEXT,
  ingredients_note TEXT,
  feeding_guide TEXT,
  variants TEXT NOT NULL DEFAULT '[]',
  images TEXT NOT NULL DEFAULT '[]',
  sold_qty INTEGER NOT NULL DEFAULT 0            -- units in committed orders (minus restocks): the "popular" sort
);
-- Storefront sorts read only one page of rows through these (D1 bills rows read).
CREATE INDEX idx_products_popular ON products(status, in_stock DESC, sold_qty DESC, id DESC);
CREATE INDEX idx_products_newest ON products(status, published_at DESC);
CREATE INDEX idx_products_status_cat ON products(status, category_id);
CREATE INDEX idx_products_status_pet ON products(status, pet_type);
CREATE INDEX idx_products_brand ON products(brand);
CREATE INDEX idx_products_price ON products(status, min_price_paise);

-- The rules the old variants/product_images tables enforced. Messages are mapped by lib/errors.ts.
CREATE TRIGGER products_json_check_insert BEFORE INSERT ON products
BEGIN
  SELECT RAISE(ABORT, 'CHECK constraint failed: products_json_shape')
   WHERE json_valid(NEW.variants) = 0 OR json_valid(NEW.images) = 0
      OR json_type(NEW.variants) <> 'array' OR json_type(NEW.images) <> 'array';
  -- A new product gets its sizes and photos in a following UPDATE (its id is needed for theirs), unless
  -- the id is given explicitly (data copies). Without one, NEW.id is -1 here.
  SELECT RAISE(ABORT, 'CHECK constraint failed: products_json_shape')
   WHERE (NEW.id IS NULL OR NEW.id < 1) AND (json_array_length(NEW.variants) > 0 OR json_array_length(NEW.images) > 0);
END;

CREATE TRIGGER products_json_check BEFORE UPDATE OF variants, images ON products
BEGIN
  SELECT RAISE(ABORT, 'CHECK constraint failed: products_json_shape')
   WHERE json_valid(NEW.variants) = 0 OR json_valid(NEW.images) = 0
      OR json_type(NEW.variants) <> 'array' OR json_type(NEW.images) <> 'array';
  SELECT RAISE(ABORT, 'CHECK constraint failed: products_json_shape')
   WHERE EXISTS (SELECT 1 FROM json_each(NEW.variants) AS e
                  WHERE e.type <> 'object'
                     OR json_type(e.value, '$.id') IS NOT 'integer'
                     OR json_extract(e.value, '$.id') / 1000 <> NEW.id
                     OR json_extract(e.value, '$.id') % 1000 = 0
                     OR json_type(e.value, '$.mrp_paise') IS NOT 'integer'
                     OR json_type(e.value, '$.price_paise') IS NOT 'integer'
                     OR json_type(e.value, '$.stock_on_hand') IS NOT 'integer'
                     OR json_type(e.value, '$.stock_reserved') IS NOT 'integer'
                     OR json_type(e.value, '$.low_stock_threshold') IS NOT 'integer'
                     OR json_type(e.value, '$.is_active') IS NOT 'integer'
                     OR json_type(e.value, '$.sort_order') IS NOT 'integer'
                     OR json_type(e.value, '$.sku') IS NOT 'text' OR trim(json_extract(e.value, '$.sku')) = ''
                     OR json_type(e.value, '$.title') IS NOT 'text');
  SELECT RAISE(ABORT, 'CHECK constraint failed: variants_price_nonneg')
   WHERE EXISTS (SELECT 1 FROM json_each(NEW.variants) AS e
                  WHERE json_extract(e.value, '$.mrp_paise') < 0 OR json_extract(e.value, '$.price_paise') < 0);
  -- Oversell protection: a reservation or commit that breaks these fails the whole batch.
  SELECT RAISE(ABORT, 'CHECK constraint failed: variants_on_hand_nonneg')
   WHERE EXISTS (SELECT 1 FROM json_each(NEW.variants) AS e WHERE json_extract(e.value, '$.stock_on_hand') < 0);
  SELECT RAISE(ABORT, 'CHECK constraint failed: variants_reserved_nonneg')
   WHERE EXISTS (SELECT 1 FROM json_each(NEW.variants) AS e WHERE json_extract(e.value, '$.stock_reserved') < 0);
  SELECT RAISE(ABORT, 'CHECK constraint failed: variants_reserved_le_on_hand')
   WHERE EXISTS (SELECT 1 FROM json_each(NEW.variants) AS e
                  WHERE json_extract(e.value, '$.stock_reserved') > json_extract(e.value, '$.stock_on_hand'));
  SELECT RAISE(ABORT, 'UNIQUE constraint failed: variants.id')
   WHERE (SELECT count(*) <> count(DISTINCT json_extract(value, '$.id')) FROM json_each(NEW.variants));
  SELECT RAISE(ABORT, 'CHECK constraint failed: products_json_shape')
   WHERE EXISTS (SELECT 1 FROM json_each(NEW.images) AS e
                  WHERE e.type <> 'object'
                     OR json_type(e.value, '$.id') IS NOT 'integer'
                     OR json_extract(e.value, '$.id') / 1000 <> NEW.id
                     OR json_extract(e.value, '$.id') % 1000 = 0
                     OR json_type(e.value, '$.sort_order') IS NOT 'integer'
                     OR json_type(e.value, '$.url') IS NOT 'text' OR json_extract(e.value, '$.url') = '');
  SELECT RAISE(ABORT, 'UNIQUE constraint failed: product_images.id')
   WHERE (SELECT count(*) <> count(DISTINCT json_extract(value, '$.id')) FROM json_each(NEW.images));
END;

-- SKUs are unique across all products (case-insensitive). Checked only when a product's SKU list changes,
-- because it reads every product: stock updates skip it.
CREATE TRIGGER products_sku_unique BEFORE UPDATE OF variants ON products
WHEN (SELECT group_concat(lower(trim(json_extract(value, '$.sku'))), char(31)) FROM json_each(NEW.variants))
     IS NOT (SELECT group_concat(lower(trim(json_extract(value, '$.sku'))), char(31)) FROM json_each(OLD.variants))
BEGIN
  SELECT RAISE(ABORT, 'UNIQUE constraint failed: variants.sku')
   WHERE EXISTS (SELECT 1 FROM json_each(NEW.variants) AS e
                  GROUP BY lower(trim(json_extract(e.value, '$.sku'))) HAVING count(*) > 1)
      OR EXISTS (SELECT 1 FROM products AS p, json_each(p.variants) AS o, json_each(NEW.variants) AS e
                  WHERE p.id <> NEW.id
                    AND lower(trim(json_extract(o.value, '$.sku'))) = lower(trim(json_extract(e.value, '$.sku'))));
END;

-- Listing columns (product cards, filters, search), recomputed whenever their sources change.
CREATE TRIGGER products_listing_insert AFTER INSERT ON products
BEGIN
  UPDATE products SET
    min_price_paise = COALESCE((SELECT MIN(json_extract(value, '$.price_paise')) FROM json_each(NEW.variants)
                                 WHERE json_extract(value, '$.is_active') = 1), 0),
    in_stock = EXISTS (SELECT 1 FROM json_each(NEW.variants) WHERE json_extract(value, '$.is_active') = 1
                         AND json_extract(value, '$.stock_on_hand') - json_extract(value, '$.stock_reserved') > 0),
    primary_image_url = (SELECT json_extract(value, '$.url') FROM json_each(NEW.images)
                          ORDER BY json_extract(value, '$.sort_order'), json_extract(value, '$.id') LIMIT 1),
    search_text = lower(NEW.name || ' ' || COALESCE(NEW.brand, '') || ' ' || COALESCE(NEW.tags, '') || ' ' ||
      COALESCE((SELECT group_concat(json_extract(value, '$.sku') || ' ' || COALESCE(json_extract(value, '$.barcode'), ''), ' ')
                FROM json_each(NEW.variants)), ''))
  WHERE id = NEW.id;
END;

CREATE TRIGGER products_listing_update AFTER UPDATE OF variants, images, name, brand, tags ON products
BEGIN
  UPDATE products SET
    min_price_paise = COALESCE((SELECT MIN(json_extract(value, '$.price_paise')) FROM json_each(NEW.variants)
                                 WHERE json_extract(value, '$.is_active') = 1), 0),
    in_stock = EXISTS (SELECT 1 FROM json_each(NEW.variants) WHERE json_extract(value, '$.is_active') = 1
                         AND json_extract(value, '$.stock_on_hand') - json_extract(value, '$.stock_reserved') > 0),
    primary_image_url = (SELECT json_extract(value, '$.url') FROM json_each(NEW.images)
                          ORDER BY json_extract(value, '$.sort_order'), json_extract(value, '$.id') LIMIT 1),
    search_text = lower(NEW.name || ' ' || COALESCE(NEW.brand, '') || ' ' || COALESCE(NEW.tags, '') || ' ' ||
      COALESCE((SELECT group_concat(json_extract(value, '$.sku') || ' ' || COALESCE(json_extract(value, '$.barcode'), ''), ' ')
                FROM json_each(NEW.variants)), ''))
  WHERE id = NEW.id;
END;

-- The sizes as rows (a view: no storage). Always filter on product_id (= variant id / 1000) as well, so only
-- that product's row is read: `WHERE v.product_id = ? / 1000 AND v.id = ?`.
CREATE VIEW product_variants AS
SELECT p.id AS product_id,
       json_extract(e.value, '$.id') AS id,
       json_extract(e.value, '$.sku') AS sku,
       json_extract(e.value, '$.barcode') AS barcode,
       json_extract(e.value, '$.title') AS title,
       json_extract(e.value, '$.weight_grams') AS weight_grams,
       json_extract(e.value, '$.pack_size') AS pack_size,
       json_extract(e.value, '$.mrp_paise') AS mrp_paise,
       json_extract(e.value, '$.price_paise') AS price_paise,
       json_extract(e.value, '$.stock_on_hand') AS stock_on_hand,
       json_extract(e.value, '$.stock_reserved') AS stock_reserved,
       json_extract(e.value, '$.low_stock_threshold') AS low_stock_threshold,
       json_extract(e.value, '$.is_active') AS is_active,
       json_extract(e.value, '$.sort_order') AS sort_order,
       json_extract(e.value, '$.expiry_date') AS expiry_date,
       json_extract(e.value, '$.created_at') AS created_at,
       json_extract(e.value, '$.updated_at') AS updated_at,
       p.name AS product_name,
       p.status AS product_status,
       p.medicine_class AS medicine_class
FROM products AS p, json_each(p.variants) AS e;

CREATE TABLE inventory_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  variant_id INTEGER NOT NULL,                   -- products.variants[].id
  batch_no TEXT NOT NULL,
  expiry_date TEXT,                              -- YYYY-MM-DD
  quantity INTEGER NOT NULL,
  received_at TEXT NOT NULL,
  notes TEXT
);
CREATE INDEX idx_batches_variant ON inventory_batches(variant_id);

CREATE TABLE inventory_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  variant_id INTEGER NOT NULL,                   -- products.variants[].id
  delta_on_hand INTEGER NOT NULL DEFAULT 0,
  delta_reserved INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL,                          -- receive | adjustment | damage | expiry | reserve | release | commit | restock | correction
  order_id INTEGER,
  note TEXT,
  actor TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_movements_variant ON inventory_movements(variant_id, id);

-- Replenishment reminder configuration per product (variant_id NULL) or per variant (override).
CREATE TABLE reminder_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id),
  variant_id INTEGER,
  is_enabled INTEGER NOT NULL DEFAULT 0,
  duration_days INTEGER NOT NULL CHECK (duration_days BETWEEN 1 AND 365),
  lead_days INTEGER NOT NULL DEFAULT 2 CHECK (lead_days >= 0),
  repeat_allowed INTEGER NOT NULL DEFAULT 0,
  template_name TEXT,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_reminder_rules ON reminder_rules(product_id, COALESCE(variant_id, 0));

-- ───────────────────────────── Delivery & discounts ─────────────────────────────
CREATE TABLE delivery_zones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  fee_paise INTEGER NOT NULL DEFAULT 0,
  free_delivery_threshold_paise INTEGER,
  min_order_paise INTEGER NOT NULL DEFAULT 0,
  cod_available INTEGER NOT NULL DEFAULT 1,
  estimated_window TEXT,
  delivery_notes TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE delivery_zone_pincodes (
  pincode TEXT PRIMARY KEY,                      -- a full PIN or a prefix (e.g. "1" … "9" for All India)
  zone_id INTEGER NOT NULL REFERENCES delivery_zones(id) ON DELETE CASCADE
);
CREATE INDEX idx_zone_pincodes_zone ON delivery_zone_pincodes(zone_id);

CREATE TABLE delivery_slots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  zone_id INTEGER REFERENCES delivery_zones(id),
  label TEXT NOT NULL,
  days_ahead INTEGER NOT NULL DEFAULT 1 CHECK (days_ahead BETWEEN 0 AND 14),
  start_time TEXT NOT NULL CHECK (start_time GLOB '[0-2][0-9]:[0-5][0-9]' AND start_time <= '23:59'),
  end_time TEXT NOT NULL CHECK (end_time GLOB '[0-2][0-9]:[0-5][0-9]' AND end_time <= '23:59'),
  cutoff_time TEXT CHECK (cutoff_time IS NULL OR (cutoff_time GLOB '[0-2][0-9]:[0-5][0-9]' AND cutoff_time <= '23:59')),
  capacity INTEGER CHECK (capacity IS NULL OR capacity > 0),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  CONSTRAINT delivery_slots_check CHECK (end_time > start_time)
);
CREATE INDEX idx_delivery_slots_zone ON delivery_slots(zone_id, sort_order) WHERE is_active = 1;

CREATE TABLE discount_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE COLLATE NOCASE,               -- NULL for automatic discounts
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('percent','fixed')),
  value INTEGER NOT NULL CHECK (value > 0),      -- percent: basis points (1000 = 10%); fixed: paise
  max_discount_paise INTEGER,
  min_order_paise INTEGER NOT NULL DEFAULT 0,
  starts_at TEXT,
  ends_at TEXT,
  is_automatic INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  stackable INTEGER NOT NULL DEFAULT 0,
  usage_limit INTEGER,
  used_count INTEGER NOT NULL DEFAULT 0,
  per_customer_limit INTEGER,
  eligibility TEXT NOT NULL DEFAULT '{}',        -- JSON {product_ids:[], category_ids:[], group_ids:[]}
  exclude_regulated INTEGER NOT NULL DEFAULT 1,  -- never discount regulated medicine lines by default
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CONSTRAINT discount_codes_usage_limit CHECK (usage_limit IS NULL OR used_count <= usage_limit)
);

-- ───────────────────────────── Orders, payments, refunds ─────────────────────────────
CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number TEXT NOT NULL UNIQUE,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  source TEXT NOT NULL CHECK (source IN ('web','admin','mcp','phone','walkin')),
  status TEXT NOT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cod','razorpay','cash','upi_manual','card_manual')),
  payment_status TEXT NOT NULL DEFAULT 'unpaid',
  fulfillment_type TEXT NOT NULL DEFAULT 'delivery' CHECK (fulfillment_type IN ('delivery','pickup')),
  stock_state TEXT NOT NULL DEFAULT 'reserved' CHECK (stock_state IN ('reserved','committed','released','restocked')),
  version INTEGER NOT NULL DEFAULT 1,            -- optimistic lock; see order_events.seq
  subtotal_paise INTEGER NOT NULL,
  discount_paise INTEGER NOT NULL DEFAULT 0,
  tax_paise INTEGER NOT NULL DEFAULT 0,          -- GST included in prices (informational breakdown)
  delivery_fee_paise INTEGER NOT NULL DEFAULT 0,
  total_paise INTEGER NOT NULL,
  amount_paid_paise INTEGER NOT NULL DEFAULT 0,
  amount_refunded_paise INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'INR',
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  customer_email TEXT,
  shipping_address TEXT,                         -- JSON snapshot
  pincode TEXT,
  delivery_zone_id INTEGER REFERENCES delivery_zones(id),
  estimated_window TEXT,
  customer_note TEXT,
  tracking_number TEXT,
  driver_name TEXT,
  driver_phone TEXT,
  requires_rx_review INTEGER NOT NULL DEFAULT 0,
  rx_review_status TEXT NOT NULL DEFAULT 'not_required' CHECK (rx_review_status IN ('not_required','pending','approved','rejected')),
  has_regulated_items INTEGER NOT NULL DEFAULT 0,
  reminder_opt_in INTEGER NOT NULL DEFAULT 0,
  razorpay_order_id TEXT UNIQUE,
  payment_expires_at TEXT,
  idempotency_key TEXT UNIQUE,
  created_by TEXT NOT NULL,
  placed_at TEXT NOT NULL,
  confirmed_at TEXT,
  delivered_at TEXT,
  cancelled_at TEXT,
  cancel_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delivery_slot_id INTEGER REFERENCES delivery_slots(id),
  delivery_window_start TEXT,
  delivery_window_end TEXT,
  CONSTRAINT orders_check CHECK (amount_refunded_paise <= amount_paid_paise)
);
CREATE INDEX idx_orders_customer ON orders(customer_id, placed_at);
CREATE INDEX idx_orders_status ON orders(status, placed_at);
CREATE INDEX idx_orders_placed ON orders(placed_at);
CREATE INDEX idx_orders_payment ON orders(payment_status, payment_method);
CREATE INDEX idx_orders_expiry ON orders(status, payment_expires_at);
CREATE INDEX idx_orders_cod_open ON orders(payment_method) WHERE amount_paid_paise < total_paise AND status NOT IN ('cancelled','returned');
CREATE INDEX idx_orders_rx_pending ON orders(placed_at) WHERE rx_review_status = 'pending';
CREATE INDEX idx_orders_slot_day ON orders(delivery_slot_id, delivery_window_start) WHERE delivery_slot_id IS NOT NULL;

CREATE TABLE order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  variant_id INTEGER NOT NULL,                   -- products.variants[].id
  sku TEXT NOT NULL,
  product_name TEXT NOT NULL,
  variant_title TEXT NOT NULL,
  category_id INTEGER,
  medicine_class TEXT NOT NULL,
  hsn_code TEXT,
  tax_rate_bp INTEGER NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_mrp_paise INTEGER NOT NULL,
  unit_price_paise INTEGER NOT NULL,
  line_subtotal_paise INTEGER NOT NULL,
  line_discount_paise INTEGER NOT NULL DEFAULT 0,
  line_tax_paise INTEGER NOT NULL DEFAULT 0,
  line_total_paise INTEGER NOT NULL,
  reminder_eligible INTEGER NOT NULL DEFAULT 0,
  reminder_duration_days INTEGER,
  reminder_lead_days INTEGER,
  reminder_repeat_allowed INTEGER NOT NULL DEFAULT 0,
  reminder_template TEXT
);
CREATE INDEX idx_order_items_order ON order_items(order_id);
CREATE INDEX idx_order_items_variant ON order_items(variant_id);

-- Status changes (kind 'status', seq = optimistic lock: two concurrent transitions cannot both insert seq N)
-- and staff notes (kind 'note').
CREATE TABLE order_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  seq INTEGER,
  from_status TEXT,
  to_status TEXT,
  actor_type TEXT NOT NULL,                      -- customer | user | mcp | system | webhook
  actor_label TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'status',
  CONSTRAINT order_events_kind_check CHECK (
    (kind = 'status' AND seq IS NOT NULL AND to_status IS NOT NULL)
    OR (kind = 'note' AND seq IS NULL AND from_status IS NULL AND to_status IS NULL AND note IS NOT NULL)),
  CONSTRAINT order_events_seq_key UNIQUE (order_id, seq)
);

CREATE TABLE discount_redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  discount_id INTEGER NOT NULL REFERENCES discount_codes(id),
  order_id INTEGER NOT NULL REFERENCES orders(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  code TEXT,
  amount_paise INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  released_at TEXT,
  UNIQUE (discount_id, order_id)
);
CREATE INDEX idx_redemptions_customer ON discount_redemptions(discount_id, customer_id);
CREATE INDEX idx_redemptions_order ON discount_redemptions(order_id);

CREATE TABLE payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  provider TEXT NOT NULL,                        -- razorpay | cod | cash | upi_manual | card_manual
  provider_order_id TEXT,
  provider_payment_id TEXT UNIQUE,
  amount_paise INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'INR',
  status TEXT NOT NULL,                          -- created | authorized | captured | failed | collected
  method TEXT,
  collected_by TEXT,
  collected_at TEXT,
  error_code TEXT,
  error_description TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_payments_order ON payments(order_id);
CREATE INDEX idx_payments_provider_order ON payments(provider_order_id);
CREATE INDEX idx_payments_failed ON payments(created_at) WHERE status = 'failed';

CREATE TABLE refunds (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  payment_id INTEGER REFERENCES payments(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  reason TEXT NOT NULL,
  method TEXT NOT NULL,                          -- razorpay | cash | upi_manual
  status TEXT NOT NULL,                          -- pending | processed | failed
  provider_refund_id TEXT UNIQUE,
  approval_id INTEGER,
  requested_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_refunds_order ON refunds(order_id);
CREATE INDEX idx_refunds_created ON refunds(created_at);

-- Private files: prescriptions only (product photos are on GitHub, docs/IMAGES.md). One D1 row holds at
-- most 2,000,000 bytes, hence the 1.9 MB cap; the browser compresses photos before upload.
CREATE TABLE stored_files (
  key TEXT PRIMARY KEY,
  area TEXT NOT NULL CHECK (area IN ('public','private')),
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 1900000),
  data BLOB NOT NULL,
  created_at TEXT NOT NULL,
  CONSTRAINT stored_files_size_matches CHECK (length(data) = size_bytes)
);

CREATE TABLE prescriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  file_key TEXT NOT NULL REFERENCES stored_files(key),
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  uploaded_at TEXT NOT NULL,
  reviewed_by TEXT,
  reviewed_at TEXT,
  review_note TEXT
);
CREATE INDEX idx_prescriptions_order ON prescriptions(order_id);

-- ───────────────────────────── Reminders ─────────────────────────────
CREATE TABLE reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  order_id INTEGER REFERENCES orders(id),
  order_item_id INTEGER REFERENCES order_items(id),
  variant_id INTEGER,                            -- products.variants[].id
  product_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('scheduled','queued','sent','failed','cancelled','paused','superseded','skipped')),
  delivered_at TEXT,
  duration_days INTEGER NOT NULL,
  lead_days INTEGER NOT NULL,
  due_at TEXT NOT NULL,                          -- UTC; computed in Asia/Kolkata calendar + send window
  channel TEXT NOT NULL DEFAULT 'whatsapp',
  internal_only INTEGER NOT NULL DEFAULT 0,      -- medicine: admin review only, never WhatsApp
  consent_event_id INTEGER REFERENCES consent_events(id),
  template_name TEXT,
  repeat_allowed INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  message_id INTEGER,
  last_error TEXT,
  status_reason TEXT,
  sent_at TEXT,
  superseded_by INTEGER REFERENCES reminders(id),
  converted_order_id INTEGER REFERENCES orders(id),
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_reminders_due ON reminders(status, due_at);
CREATE INDEX idx_reminders_customer ON reminders(customer_id, variant_id, status);
CREATE INDEX idx_reminders_order_item_any ON reminders(order_item_id) WHERE order_item_id IS NOT NULL;
CREATE INDEX idx_reminders_sent ON reminders(sent_at) WHERE status = 'sent';
-- At most one active (not yet sent) reminder per purchased line.
CREATE UNIQUE INDEX uq_reminders_item ON reminders(order_item_id) WHERE order_item_id IS NOT NULL AND status IN ('scheduled','queued','paused');

-- ───────────────────────────── WhatsApp messaging & campaigns ─────────────────────────────
CREATE TABLE message_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,                            -- Meta template name (approved externally)
  language TEXT NOT NULL DEFAULT 'en',
  category TEXT NOT NULL CHECK (category IN ('utility','marketing','authentication')),
  purpose TEXT NOT NULL,                         -- order_confirmation | order_status | payment_update | reminder | marketing | otp
  status TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('approved','pending','rejected','paused','disabled')),
  body_preview TEXT NOT NULL,
  variables TEXT NOT NULL DEFAULT '[]',
  medicine_cleared INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (name, language)
);

CREATE TABLE whatsapp_conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone_e164 TEXT NOT NULL UNIQUE,
  customer_id INTEGER REFERENCES customers(id),
  last_inbound_at TEXT,                          -- customer service window = 24h after this
  last_message_at TEXT,
  last_message_preview TEXT,
  unread_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_conversations_last ON whatsapp_conversations(last_message_at);
CREATE INDEX idx_conversations_customer ON whatsapp_conversations(customer_id);
CREATE INDEX idx_conversations_unread ON whatsapp_conversations(unread_count) WHERE unread_count > 0;

CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER REFERENCES whatsapp_conversations(id),
  customer_id INTEGER REFERENCES customers(id),
  phone_e164 TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('outbound','inbound')),
  kind TEXT NOT NULL,                            -- template | text
  template_name TEXT,
  category TEXT,
  body TEXT,
  provider_message_id TEXT UNIQUE,
  status TEXT NOT NULL,
  error TEXT,
  est_cost_millipaise INTEGER NOT NULL DEFAULT 0,  -- 1 paise = 1000 millipaise
  related_type TEXT,
  related_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_messages_conversation ON messages(conversation_id, id);
CREATE INDEX idx_messages_related ON messages(related_type, related_id);
CREATE INDEX idx_messages_created ON messages(created_at);

CREATE TABLE campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','scheduled','sending','paused','completed','cancelled')),
  template_id INTEGER NOT NULL REFERENCES message_templates(id),
  audience TEXT NOT NULL,                        -- JSON segment filter
  variables TEXT NOT NULL DEFAULT '{}',
  featured_product_ids TEXT NOT NULL DEFAULT '[]',
  recipient_cap INTEGER NOT NULL DEFAULT 500,
  budget_cap_millipaise INTEGER NOT NULL DEFAULT 50000000,
  estimated_recipients INTEGER,
  suppressed_count INTEGER,
  estimated_cost_millipaise INTEGER,
  approval_id INTEGER,
  confirmed_by TEXT,
  confirmed_at TEXT,
  scheduled_at TEXT,
  started_at TEXT,
  completed_at TEXT,
  spent_millipaise INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE campaign_recipients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL REFERENCES campaigns(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  phone_e164 TEXT NOT NULL,
  status TEXT NOT NULL,
  skip_reason TEXT,
  message_id INTEGER,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (campaign_id, customer_id),
  UNIQUE (campaign_id, phone_e164)
);
CREATE INDEX idx_campaign_recipients_status ON campaign_recipients(campaign_id, status);
CREATE INDEX idx_campaign_recipients_message ON campaign_recipients(message_id) WHERE message_id IS NOT NULL;

-- Durable outbox for external sends (WhatsApp). Claimed with a lease by the cron job.
CREATE TABLE outbox_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pending','leased','done','failed','dead','ambiguous','cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  run_after TEXT NOT NULL,
  lease_until TEXT,
  lease_owner TEXT,
  last_error TEXT,
  related_type TEXT,
  related_id INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_outbox_claim ON outbox_jobs(status, run_after);
CREATE INDEX idx_outbox_related ON outbox_jobs(related_type, related_id);

CREATE TABLE webhook_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  received_at TEXT NOT NULL,
  UNIQUE (provider, event_id)
);

-- ───────────────────────────── Customer access (OTP / verified sessions) ─────────────────────────────
CREATE TABLE otp_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  phone_e164 TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_otp_phone ON otp_codes(phone_e164, created_at);

CREATE TABLE customer_sessions (
  id TEXT PRIMARY KEY,                           -- SHA-256 of cookie token
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);

-- ───────────────────────────── Approvals, idempotency, audit, settings ─────────────────────────────
CREATE TABLE approval_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  payload TEXT NOT NULL,                         -- immutable JSON
  payload_hash TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','executed','expired','failed')),
  requested_by TEXT NOT NULL,
  requested_source TEXT NOT NULL,
  decided_by TEXT,
  decided_at TEXT,
  executed_at TEXT,
  result TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  decision_note TEXT
);
CREATE INDEX idx_approvals_status ON approval_requests(status, created_at);

CREATE TABLE idempotency_keys (
  scope TEXT NOT NULL,
  key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (scope, key)
);

CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_type TEXT NOT NULL,
  actor_id TEXT,
  actor_label TEXT NOT NULL,
  source TEXT NOT NULL,
  action TEXT NOT NULL,
  resource_type TEXT,
  resource_id TEXT,
  before_json TEXT,
  after_json TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('success','denied','error')),
  detail TEXT,
  request_id TEXT,
  ip TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_created ON audit_logs(created_at);
CREATE INDEX idx_audit_resource ON audit_logs(resource_type, resource_id);
CREATE INDEX idx_audit_actor ON audit_logs(actor_type, actor_id);

CREATE TABLE store_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,                           -- JSON
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE TABLE system_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Append-only records.
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit_logs are append-only'); END;
CREATE TRIGGER audit_logs_no_delete BEFORE DELETE ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit_logs are append-only'); END;
CREATE TRIGGER order_events_no_update BEFORE UPDATE ON order_events BEGIN SELECT RAISE(ABORT, 'order history is append-only'); END;
CREATE TRIGGER consent_events_no_update BEFORE UPDATE ON consent_events BEGIN SELECT RAISE(ABORT, 'consent events are append-only'); END;

-- ───────────────────────────── Storefront content (admin-editable) ─────────────────────────────
CREATE TABLE site_sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  page TEXT NOT NULL CHECK (page IN ('home','listing','product','checkout','order','footer')),
  section TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(content)),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  updated_by TEXT,
  UNIQUE (page, section)
);

CREATE TABLE nav_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  menu TEXT NOT NULL CHECK (menu IN ('header','footer_shop','footer_orders','footer_policies')),
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  link_type TEXT NOT NULL CHECK (link_type IN ('category','policy','page','offers','url')),
  target TEXT,
  highlight INTEGER NOT NULL DEFAULT 0 CHECK (highlight IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1)),
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_nav_links_menu ON nav_links(menu, sort_order) WHERE is_active = 1;

CREATE TABLE product_collections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  sort_mode TEXT NOT NULL DEFAULT 'manual' CHECK (sort_mode IN ('manual','newest','discounted')),
  updated_at TEXT NOT NULL
);

CREATE TABLE product_collection_items (
  collection_id INTEGER NOT NULL REFERENCES product_collections(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (collection_id, product_id)
);
CREATE INDEX idx_collection_items_product ON product_collection_items(product_id);

CREATE TABLE product_related (
  product_id INTEGER NOT NULL REFERENCES products(id),
  related_product_id INTEGER NOT NULL REFERENCES products(id),
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (product_id, related_product_id),
  CONSTRAINT product_related_check CHECK (product_id <> related_product_id)
);
CREATE INDEX idx_product_related_related ON product_related(related_product_id);

CREATE TABLE attributes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE CHECK (length(slug) BETWEEN 1 AND 40 AND slug GLOB '[a-z0-9]*' AND slug NOT GLOB '*[^a-z0-9-]*'),
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','option')),
  is_filterable INTEGER NOT NULL DEFAULT 0 CHECK (is_filterable IN (0,1)),
  show_on_product INTEGER NOT NULL DEFAULT 1 CHECK (show_on_product IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE attribute_options (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attribute_id INTEGER NOT NULL REFERENCES attributes(id) ON DELETE CASCADE,
  value TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  UNIQUE (attribute_id, value)
);

CREATE TABLE product_attribute_values (
  product_id INTEGER NOT NULL REFERENCES products(id),
  attribute_id INTEGER NOT NULL REFERENCES attributes(id) ON DELETE CASCADE,
  value TEXT NOT NULL,
  PRIMARY KEY (product_id, attribute_id)
);
CREATE INDEX idx_pav_filter ON product_attribute_values(attribute_id, value);

CREATE TABLE admin_menu_items (
  item_key TEXT PRIMARY KEY,
  label TEXT CHECK (label IS NULL OR length(label) BETWEEN 1 AND 40),
  menu_group TEXT NOT NULL DEFAULT 'main' CHECK (menu_group IN ('main','more')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_hidden INTEGER NOT NULL DEFAULT 0 CHECK (is_hidden IN (0,1)),
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

-- ───────────────────────────── Reference data ─────────────────────────────
INSERT INTO roles (name, description, permissions) VALUES
 ('owner', 'Store owner: everything, including staff roles, refunds approval and campaign sends', '["*"]'),
 ('admin', 'Manager: all store operations except staff roles and secret-bearing settings', '["catalog:*","inventory:*","customers:*","orders:*","payments:*","refunds:*","discounts:*","delivery:*","reminders:*","messages:*","campaigns:*","reports:read","settings:read","settings:write","audit:read","approvals:decide"]'),
 ('operations', 'Day-to-day fulfillment: catalog, stock, orders, COD, delivery, reminders, inbox replies', '["catalog:read","catalog:write","inventory:write","customers:read","customers:write","customers:pii","orders:read","orders:write","payments:write","delivery:write","reminders:read","reminders:write","messages:read","messages:send","discounts:read","reports:read"]'),
 ('marketing', 'Marketing: segments, templates and campaign drafts (sending needs owner/admin approval)', '["catalog:read","customers:read","segments:write","discounts:read","discounts:write","campaigns:read","campaigns:write","messages:read","reminders:read","reports:read"]');

-- Default storefront content: the owner's design copy. Tokens ({payment_methods}, {delivery_areas},
-- {free_delivery_threshold}) are filled from settings and delivery zones.
INSERT INTO site_sections (page, section, sort_order, updated_at, content) VALUES
('home', 'hero', 10, '2026-12-23T00:00:00.000Z', '{"heading":"How long does a bag last at your place?","day_options":[7,10,15,30],"default_days":10,"cta_label":"Shop food","cta_target":"/shop"}'),
('home', 'pets', 20, '2026-12-23T00:00:00.000Z', '{"heading":"Who’s at home?","tiles":[]}'),
('home', 'shelf', 30, '2026-12-23T00:00:00.000Z', '{"heading":"Fresh on the shelf","source":"newest","collection_slug":null,"limit":4,"link_label":"See the whole shop","link_target":"/shop"}'),
('home', 'nudge', 40, '2026-12-23T00:00:00.000Z', '{"heading":"We nudge.\nYou decide.","body":"It’s a reminder, not a subscription charge. Nothing is ordered or billed until you say so, and STOP really does stop it.","cta_label":"Set a reminder on a pack","cta_target":"/shop","chat":[{"from":"shop","text":"Hi Meera, your chicken & rice may be running low soon."},{"from":"customer","text":"Same bag please. He’s staring at the bowl."},{"from":"shop","text":"Here’s your link. It’s only an order once you confirm it."}]}'),
('home', 'features', 50, '2026-12-23T00:00:00.000Z', '{"items":[{"icon":"delivery","title":"We carry it to your door","text":"Our own delivery to {delivery_areas}, free above {free_delivery_threshold}. Or pick it up from the shop."},{"icon":"payment","title":"Pay now or at the door","text":"{payment_methods}"},{"icon":"phone","title":"Just your mobile number","text":"No account and no password. Email is optional."}]}'),
('product', 'reminder', 10, '2026-12-23T00:00:00.000Z', '{"heading":"Remind me on WhatsApp before it runs out","note":"A reminder only. We never order or charge automatically."}'),
('product', 'related', 20, '2026-12-23T00:00:00.000Z', '{"heading":"Good with this"}'),
('checkout', 'intro', 10, '2026-12-23T00:00:00.000Z', '{"heading":"Checkout","text":"No account or password. We link orders to your mobile number."}'),
('checkout', 'whatsapp', 20, '2026-12-23T00:00:00.000Z', '{"heading":"WhatsApp messages","text":"All optional. Change them any time from your order link."}'),
('order', 'preferences', 10, '2026-12-23T00:00:00.000Z', '{"heading":"WhatsApp preferences","text":"Changes apply straight away, including to messages already queued.","stop_label":"Stop all WhatsApp messages","stop_note":"You can also reply STOP to any message."}'),
('footer', 'note', 10, '2026-12-23T00:00:00.000Z', '{"text":"Prices include GST. Medicines are listed only after licence and compliance review."}');

INSERT INTO product_collections (slug, name, sort_mode, updated_at) VALUES
('home-shelf', 'Fresh on the shelf', 'newest', '2026-12-23T00:00:00.000Z');

INSERT INTO attributes (slug, name, kind, is_filterable, show_on_product, sort_order, updated_at) VALUES
('food-type', 'Food type', 'option', 1, 1, 10, '2026-12-23T00:00:00.000Z'),
('life-stage', 'Life stage', 'option', 1, 1, 20, '2026-12-23T00:00:00.000Z'),
('country-of-origin', 'Country of origin', 'text', 0, 1, 30, '2026-12-23T00:00:00.000Z'),
('made-by', 'Made by', 'text', 0, 1, 40, '2026-12-23T00:00:00.000Z');
INSERT INTO attribute_options (attribute_id, value, sort_order)
SELECT a.id, v.column2, v.column3 FROM attributes a
JOIN (VALUES ('food-type','Dry food',10), ('food-type','Wet food',20), ('food-type','Treats',30),
             ('life-stage','Puppy / kitten',10), ('life-stage','Adult',20), ('life-stage','Senior',30)) AS v
  ON v.column1 = a.slug;
