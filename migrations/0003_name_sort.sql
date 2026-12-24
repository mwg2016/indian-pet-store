-- Storefront "Name, A to Z": a page follows this index instead of sorting every published product.
CREATE INDEX idx_products_name ON products(status, name);
