-- Development/staging fixtures. NOT for production (replace with the store's real catalog via CSV import).
-- Prices are integer paise. Regulated items are seeded as drafts to demonstrate the compliance gate.

INSERT INTO categories (id, name, slug, description, sort_order, created_at, updated_at) VALUES
 (1, 'Dog Food', 'dog-food', 'Dry and wet food for puppies, adults and seniors', 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (2, 'Cat Food', 'cat-food', 'Kibble, gravy pouches and kitten food', 2, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (3, 'Treats & Chews', 'treats', 'Biscuits, sticks and dental chews', 3, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (4, 'Accessories', 'accessories', 'Collars, leashes, bowls and beds', 4, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (5, 'Grooming', 'grooming', 'Shampoos, brushes and hygiene', 5, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (6, 'Litter', 'litter', 'Cat litter and accessories', 6, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (7, 'Bird & Fish', 'bird-fish', 'Seeds, flakes and aquarium care', 7, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (8, 'Pet Health', 'pet-health', 'Veterinary products (available only where permitted)', 8, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');

INSERT INTO products (id, slug, name, brand, category_id, pet_type, description, tags, status, medicine_class, storage_instructions, hsn_code, tax_rate_bp, created_at, updated_at, published_at) VALUES
 (1, 'pedigree-adult-chicken-vegetables', 'Adult Dry Dog Food — Chicken & Vegetables', 'Pedigree', 1, 'dog', 'Complete and balanced nutrition for adult dogs with real chicken and vegetables. Supports healthy digestion and a shiny coat.', '["dry food","adult","chicken"]', 'published', 'ordinary', 'Store in a cool, dry place. Close the pack after use.', '2309', 1800, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (2, 'drools-puppy-starter', 'Puppy Starter Dry Food', 'Drools', 1, 'dog', 'High-protein starter food for puppies up to 4 months, with DHA for brain development.', '["puppy","dry food"]', 'published', 'ordinary', 'Store in a cool, dry place.', '2309', 1800, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (3, 'royal-canin-maxi-adult', 'Maxi Adult Dry Dog Food', 'Royal Canin', 1, 'dog', 'Tailored nutrition for large breed adult dogs (26–44 kg).', '["large breed","premium"]', 'published', 'ordinary', NULL, '2309', 1800, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (4, 'whiskas-adult-ocean-fish', 'Adult Cat Food — Ocean Fish', 'Whiskas', 2, 'cat', 'Crunchy, complete food for adult cats with omega-3 & 6 for healthy skin and coat.', '["dry food","fish"]', 'published', 'ordinary', 'Store in a cool, dry place.', '2309', 1800, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (5, 'me-o-gravy-tuna-pouch', 'Tuna in Gravy Pouch (pack)', 'Me-O', 2, 'cat', 'Wet food pouches made with real tuna. Great as a meal or topper.', '["wet food","pouch"]', 'published', 'ordinary', 'Refrigerate after opening; use within 24 hours.', '2309', 1800, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (6, 'dental-chew-sticks', 'Dental Chew Sticks', 'Gnawlers', 3, 'dog', 'Daily dental chews that help reduce plaque and freshen breath.', '["dental","treat"]', 'published', 'ordinary', NULL, '2309', 1800, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (7, 'nylon-reflective-leash', 'Reflective Nylon Leash', 'Trixie', 4, 'dog', 'Durable 1.5 m leash with reflective stitching for evening walks.', '["leash","walk"]', 'published', 'ordinary', NULL, '4201', 1200, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (8, 'stainless-steel-bowl', 'Anti-skid Stainless Steel Bowl', 'Petsport', 4, 'all', 'Rust-proof bowl with rubber base. Dishwasher safe.', '["bowl"]', 'published', 'ordinary', NULL, '7323', 1200, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (9, 'oatmeal-pet-shampoo', 'Oatmeal Soothing Pet Shampoo', 'Wahl', 5, 'all', 'Gentle, soap-free shampoo for sensitive skin.', '["shampoo","grooming"]', 'published', 'ordinary', NULL, '3305', 1800, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (10, 'clumping-cat-litter', 'Clumping Cat Litter — Lavender', 'Kitty Nest', 6, 'cat', 'Low-dust bentonite litter with fast clumping and odour control.', '["litter"]', 'published', 'ordinary', 'Keep dry.', '2508', 500, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (11, 'budgie-seed-mix', 'Budgie Seed Mix', 'Vitapol', 7, 'bird', 'Balanced seed blend for budgies and small parakeets.', '["seeds","bird"]', 'published', 'ordinary', NULL, '1209', 500, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (12, 'tropical-fish-flakes', 'Tropical Fish Flakes', 'Tetra', 7, 'fish', 'Complete daily food for tropical fish.', '["fish food"]', 'published', 'ordinary', NULL, '2309', 1800, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 -- Regulated examples: stay draft/unpurchasable until the compliance gate is cleared.
 (13, 'tick-flea-spot-on-dog', 'Tick & Flea Spot-on (Dogs 10–20 kg)', 'Example Vet', 8, 'dog', 'Veterinary product. Availability depends on regulatory clearance.', '["tick","flea"]', 'draft', 'unclassified', 'Store below 25°C away from children.', '3004', 1200, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', NULL),
 (14, 'multivitamin-syrup-pets', 'Multivitamin Syrup for Pets', 'Example Vet', 8, 'all', 'Nutritional supplement. Availability depends on regulatory clearance.', '["supplement"]', 'draft', 'otc', 'Store in a cool place.', '3004', 1200, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', NULL);

INSERT INTO variants (product_id, sku, title, weight_grams, mrp_paise, price_paise, stock_on_hand, low_stock_threshold, sort_order, created_at, updated_at) VALUES
 (1, 'PED-AD-CV-1200', '1.2 kg', 1200, 39000, 35500, 40, 8, 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (1, 'PED-AD-CV-3000', '3 kg', 3000, 85000, 76500, 25, 5, 2, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (1, 'PED-AD-CV-10000', '10 kg', 10000, 252000, 219900, 6, 3, 3, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (2, 'DRL-PUP-1200', '1.2 kg', 1200, 36000, 32900, 30, 6, 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (2, 'DRL-PUP-3000', '3 kg', 3000, 79000, 71900, 3, 4, 2, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (3, 'RC-MAXI-AD-4000', '4 kg', 4000, 345000, 329900, 8, 3, 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (4, 'WSK-AD-FISH-480', '480 g', 480, 21500, 19900, 35, 8, 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (4, 'WSK-AD-FISH-1200', '1.2 kg', 1200, 47000, 43900, 18, 5, 2, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (5, 'MEO-TUNA-12x80', '12 × 80 g', 960, 57600, 49900, 22, 5, 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (6, 'GNW-DENTAL-7', '7 sticks', 180, 19900, 17900, 50, 10, 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (7, 'TRX-LEASH-M', 'Medium (15 mm)', NULL, 69900, 54900, 12, 3, 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (7, 'TRX-LEASH-L', 'Large (20 mm)', NULL, 79900, 64900, 0, 3, 2, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (8, 'PSP-BOWL-500', '500 ml', NULL, 34900, 29900, 20, 4, 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (9, 'WHL-OAT-SHMP-250', '250 ml', NULL, 59900, 52900, 14, 4, 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (10, 'KN-LITTER-LAV-5', '5 kg', 5000, 49900, 42900, 16, 4, 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (11, 'VTP-BUDGIE-500', '500 g', 500, 24900, 21900, 9, 3, 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (12, 'TET-FLAKES-100', '100 g', 100, 45000, 39900, 7, 3, 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (13, 'EXV-TICK-DOG-M', '1 pipette', NULL, 69000, 65000, 10, 3, 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (14, 'EXV-MULTIVIT-200', '200 ml', NULL, 32000, 29500, 10, 3, 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');

INSERT INTO inventory_movements (variant_id, delta_on_hand, reason, note, actor, created_at)
 SELECT id, stock_on_hand, 'receive', 'Opening stock (seed)', 'seed', '2026-12-22T00:00:00.000Z' FROM variants WHERE stock_on_hand > 0;

-- Example batch with expiry for the medicine SKU
INSERT INTO inventory_batches (variant_id, batch_no, expiry_date, quantity, received_at) SELECT id, 'B2611A', '2027-11-30', 10, '2026-12-22T00:00:00.000Z' FROM variants WHERE sku = 'EXV-TICK-DOG-M';
UPDATE variants SET expiry_date = '2027-11-30' WHERE sku = 'EXV-TICK-DOG-M';

-- Replenishment rules: food & litter (medicine stays disabled pending compliance review)
INSERT INTO reminder_rules (product_id, variant_id, is_enabled, duration_days, lead_days, repeat_allowed, updated_at) VALUES
 (1, NULL, 1, 30, 3, 0, '2026-12-22T00:00:00.000Z'),
 (1, (SELECT id FROM variants WHERE sku = 'PED-AD-CV-1200'), 1, 10, 2, 0, '2026-12-22T00:00:00.000Z'),
 (2, NULL, 1, 10, 2, 0, '2026-12-22T00:00:00.000Z'),
 (3, NULL, 1, 30, 3, 0, '2026-12-22T00:00:00.000Z'),
 (4, NULL, 1, 20, 2, 0, '2026-12-22T00:00:00.000Z'),
 (5, NULL, 1, 7, 2, 0, '2026-12-22T00:00:00.000Z'),
 (10, NULL, 1, 21, 3, 0, '2026-12-22T00:00:00.000Z'),
 (13, NULL, 0, 30, 3, 0, '2026-12-22T00:00:00.000Z');

-- Denormalized listing fields
UPDATE products SET
  min_price_paise = COALESCE((SELECT MIN(price_paise) FROM variants WHERE product_id = products.id AND is_active = 1), 0),
  in_stock = CASE WHEN EXISTS (SELECT 1 FROM variants WHERE product_id = products.id AND is_active = 1 AND stock_on_hand - stock_reserved > 0) THEN 1 ELSE 0 END,
  search_text = lower(name || ' ' || COALESCE(brand,'') || ' ' || COALESCE(tags,'') || ' ' || COALESCE((SELECT group_concat(sku, ' ') FROM variants WHERE product_id = products.id), ''));

-- Delivery zones (sample PIN codes — replace with the store's real service area)
INSERT INTO delivery_zones (id, name, fee_paise, free_delivery_threshold_paise, min_order_paise, cod_available, estimated_window, delivery_notes, created_at, updated_at) VALUES
 (1, 'City centre', 3000, 99900, 19900, 1, 'Same day if ordered before 4 pm', 'Delivered by our own staff, 10 am – 8 pm', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (2, 'Outer areas', 6000, 199900, 49900, 1, 'Next day', 'Call-ahead delivery', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 (3, 'Prepaid-only zone', 8000, NULL, 79900, 0, '1–2 days', 'Online payment only', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');
INSERT INTO delivery_zone_pincodes (pincode, zone_id) VALUES
 ('110001', 1), ('110002', 1), ('110003', 1), ('110005', 1),
 ('110017', 2), ('110019', 2), ('110024', 2),
 ('122001', 3);

-- WhatsApp templates (must also be created & approved in WhatsApp Manager with the same names)
INSERT INTO message_templates (name, language, category, purpose, status, body_preview, variables, created_at, updated_at) VALUES
 ('order_confirmation', 'en', 'utility', 'order_confirmation', 'approved', 'Hi {{1}}, thank you! Your order {{2}} for {{3}} has been placed. Track it here: {{4}}', '["name","order_number","total","link"]', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 ('order_status_update', 'en', 'utility', 'order_status', 'approved', 'Hi {{1}}, your order {{2}} is now {{3}}. Details: {{4}}', '["name","order_number","status","link"]', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 ('payment_received', 'en', 'utility', 'payment_update', 'approved', 'Hi {{1}}, we received your payment of {{2}} for order {{3}}. Details: {{4}}', '["name","total","order_number","link"]', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 ('replenishment_reminder', 'en', 'marketing', 'reminder', 'approved', 'Hi {{1}}, your {{2}} may be running low soon. Manage reminders: {{3}}', '["name","pet_food","link"]', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 ('weekend_offer', 'en', 'marketing', 'marketing', 'approved', 'Hi {{1}}! {{2}} this weekend at our store. Stop offers anytime: {{3}}', '["name","offer","link"]', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 ('login_code', 'en', 'authentication', 'otp', 'approved', '{{1}} is your verification code.', '["code"]', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');

INSERT INTO discount_codes (code, name, type, value, max_discount_paise, min_order_paise, is_automatic, is_active, stackable, usage_limit, per_customer_limit, eligibility, exclude_regulated, created_at, updated_at) VALUES
 ('WELCOME10', 'Welcome 10% (max ₹150)', 'percent', 1000, 15000, 49900, 0, 1, 0, 500, 1, '{}', 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z'),
 ('CAT50', '₹50 off cat food', 'fixed', 5000, NULL, 39900, 0, 1, 0, NULL, 2, '{"category_ids":[2]}', 1, '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');

INSERT INTO customer_groups (name, description, created_at) VALUES
 ('Dog owners', 'Customers with dogs', '2026-12-22T00:00:00.000Z'),
 ('Cat owners', 'Customers with cats', '2026-12-22T00:00:00.000Z'),
 ('Repeat buyers', 'Ordered 3+ times', '2026-12-22T00:00:00.000Z');
