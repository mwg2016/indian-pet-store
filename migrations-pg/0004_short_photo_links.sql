-- Product photos on GitHub: the database keeps only the part of each link after the fixed base, which now lives
-- in code (src/shared/photos.ts, PHOTO_BASE_URL). The Worker adds the base back whenever it sends a link out.
--   https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/6345/x.webp  →  6345/x.webp
-- github_path follows from the stored name ('products/' || url), so it is dropped. Other links (Shopify CDN,
-- /media/…) are not touched. primary_image_url is recomputed by the products trigger. Twin of migrations/0004.
UPDATE products
SET images = (SELECT COALESCE(jsonb_agg(t.e - 'github_path' ORDER BY t.n), '[]'::jsonb)
              FROM jsonb_array_elements(replace(products.images::text, '"https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/', '"')::jsonb)
                   WITH ORDINALITY AS t(e, n))
WHERE images::text LIKE '%"https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/%';

UPDATE products
SET description = replace(description, 'src="https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/', 'src="')
WHERE description LIKE '%src="https://raw.githubusercontent.com/mwg2016/pet-store-images/main/products/%';
