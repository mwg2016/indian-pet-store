-- Manufacturer shown in a product's "Medicine details" / "Product details" table on the storefront.
-- Free text written by staff (name, address, licence number as printed on the pack). NULL hides the row.
-- Twin of migrations/0006.
ALTER TABLE products ADD COLUMN IF NOT EXISTS manufacturer TEXT;
