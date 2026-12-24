-- Product photos on GitHub: the database keeps only the part of each link after the fixed base, which now lives
-- in code (src/shared/photos.ts, PHOTO_BASE_URL). The Worker adds the base back whenever it sends a link out.
--   https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/6345/x.webp  →  6345/x.webp
-- github_path follows from the stored name ("products/" || url), so it is dropped. Other links (Shopify CDN,
-- /media/…) are not touched. primary_image_url is recomputed by the products trigger. Twin: migrations-pg/0004.
-- instr(), not LIKE: D1 refuses LIKE patterns longer than 50 bytes.
UPDATE products
SET images = (SELECT json_group_array(json_remove(e.value, '$.github_path'))
              FROM json_each(replace(products.images, '"https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/', '"')) AS e)
WHERE instr(images, '"https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/') > 0;

UPDATE products
SET description = replace(description, 'src="https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/', 'src="')
WHERE instr(description, 'src="https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/') > 0;
