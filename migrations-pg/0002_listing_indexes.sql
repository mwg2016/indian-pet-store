-- Storefront reads (twin of migrations/0002_listing_indexes.sql for D1).
-- "Related products" on a product page: same category, then same pet, in stock first, newest first.
-- These replace the plain (status, category_id) / (status, pet_type) indexes; the old ones are prefixes.
DROP INDEX IF EXISTS idx_products_status_cat;
DROP INDEX IF EXISTS idx_products_status_pet;
CREATE INDEX idx_products_related_cat ON products(status, category_id, in_stock DESC, id DESC);
CREATE INDEX idx_products_related_pet ON products(status, pet_type, in_stock DESC, id DESC);
