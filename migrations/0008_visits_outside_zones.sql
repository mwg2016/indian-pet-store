-- Visitor areas keeps only PIN codes outside every active delivery zone, one row per PIN code with running counts
-- (admin → Visitor areas). It replaces the daily totals of 0007, which are not carried over: they also counted
-- areas the shop already delivers to. No IP address, device or customer is stored. A PIN code not seen for 180 days
-- is removed (services/housekeeping.ts).
-- Twin: migrations-pg/0008.
DROP TABLE area_visits;

CREATE TABLE area_visits (
  pincode TEXT PRIMARY KEY,
  city TEXT NOT NULL DEFAULT '',                 -- from the internet connection; '' when only typed
  state TEXT NOT NULL DEFAULT '',
  visits INTEGER NOT NULL DEFAULT 0,             -- sessions whose connection points to this PIN code (approximate)
  pin_checks INTEGER NOT NULL DEFAULT 0,         -- sessions in which a customer typed this PIN code
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
) WITHOUT ROWID;
