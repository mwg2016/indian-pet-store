-- 1. Free gifts: an automatic discount with gift_variant_id adds one unit of that variant to the order at Rs 0
--    instead of taking money off (its type/value are then unused). The gift's order line has is_gift = 1.
-- 2. area_visits: how many visits came from each area per day (admin → Visitor areas). Totals only: no IP address,
--    device or customer is stored. source 'network' = place guessed from the internet connection, 'customer' = PIN
--    code the visitor entered. Pruned after 180 days (services/housekeeping.ts).
-- Twin: migrations/0007.
ALTER TABLE discount_codes ADD COLUMN IF NOT EXISTS gift_variant_id BIGINT;
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS is_gift BIGINT NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS area_visits (
  day TEXT NOT NULL,                             -- IST date, YYYY-MM-DD
  source TEXT NOT NULL CHECK (source IN ('network','customer')),
  pincode TEXT NOT NULL DEFAULT '',              -- '' = not known
  city TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '',                -- the country, for visits from outside India
  visits BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (day, source, pincode, city, state)
);
