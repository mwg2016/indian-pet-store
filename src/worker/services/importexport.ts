import { all, audit, type Ctx, first, pick, requirePerm } from "../lib/context";
import { parseCsv, toCsv } from "../lib/csv";
import { invalid } from "../lib/errors";
import { maskPhone, normalizePhone } from "../lib/phone";
import { addProductImageLinks, createProduct, IMAGE_LINKS_MAX, manageCategory, manageVariant, MEDICINE_CLASSES, PET_TYPES, setProductStatus, slugify, updateProduct } from "./catalog";
import { expandPhotoLinks, photoUrl } from "../../shared/photos";
import { createCustomer, manageTags } from "./customers";
import { findVariant, holdsSku, jpath, parseImages, variantJoin } from "../lib/variants";

const MAX_ROWS = 1000;

// ── Exports ──
export async function exportCsv(ctx: Ctx, kind: string, params: Record<string, string | undefined>): Promise<string> {
  switch (kind) {
    case "products": {
      requirePerm(ctx, "catalog:read");
      const rows = await all(ctx.db, `SELECT p.slug AS product_slug, p.name AS product_name, p.brand, c.slug AS category_slug, p.pet_type, p.medicine_class, p.hsn_code, p.tax_rate_bp, p.status,
          p.description, ${pick(ctx.db, `REPLACE(REPLACE(REPLACE(p.tags, '["', ''), '"]', ''), '","', '|')`, "(SELECT string_agg(t.value, '|') FROM jsonb_array_elements_text(p.tags) AS t(value))")} AS tags, v.sku, v.title AS variant_title, v.barcode, v.weight_grams, v.mrp_paise, v.price_paise,
          v.stock_on_hand, v.stock_reserved, v.low_stock_threshold, v.expiry_date,
          ${pick(ctx.db,
            "(SELECT group_concat(u, '|') FROM (SELECT json_extract(value, '$.url') AS u FROM json_each(p.images) ORDER BY json_extract(value, '$.sort_order'), json_extract(value, '$.id')))",
            "(SELECT string_agg(x.value->>'url', '|' ORDER BY (x.value->>'sort_order')::bigint, (x.value->>'id')::bigint) FROM jsonb_array_elements(p.images) AS x(value))")} AS image_urls
        FROM products p ${variantJoin()} LEFT JOIN categories c ON c.id = p.category_id ORDER BY p.id, v.sort_order, v.id`);
      // image_urls: the photos as full links (a GitHub photo is stored short), the same column the import reads.
      return toCsv((rows as any[]).map((r) => ({ ...r, description: expandPhotoLinks(r.description), image_urls: r.image_urls ? String(r.image_urls).split("|").map((u) => photoUrl(u)).join("|") : "" })));
    }
    case "stock": {
      requirePerm(ctx, "catalog:read");
      const rows = await all(ctx.db, `SELECT v.sku, v.product_name AS product, v.title AS variant, v.stock_on_hand, v.stock_reserved, v.stock_on_hand - v.stock_reserved AS available, v.low_stock_threshold, v.expiry_date, v.price_paise
        FROM product_variants v WHERE v.is_active = 1 ORDER BY v.product_name`);
      return toCsv(rows as any[]);
    }
    case "customers": {
      requirePerm(ctx, "customers:read");
      const pii = ctx.perms.has("customers:pii");
      const rows = await all<any>(ctx.db, `SELECT c.id, c.name, c.phone_e164, c.email, c.city, c.pincode, c.order_count, c.total_spent_paise, c.last_order_at, c.created_at,
          ${pick(ctx.db, "(SELECT group_concat(value, '|') FROM json_each(c.tags))", "(SELECT string_agg(t.value, '|') FROM jsonb_array_elements_text(c.tags) AS t(value))")} AS tags,
          ${jpath(ctx.db, "c.consents", "marketing.granted", "int")} AS marketing_consent
        FROM customers c WHERE c.status = 'active' ORDER BY c.id`);
      return toCsv(rows.map((r) => ({ ...r, phone_e164: pii ? r.phone_e164 : maskPhone(r.phone_e164), email: pii ? r.email : r.email ? "•••" : "" })));
    }
    case "orders":
    case "sales": {
      requirePerm(ctx, "orders:read");
      const w: string[] = [];
      const p: unknown[] = [];
      if (params.from) { w.push("o.placed_at >= ?"); p.push(params.from); }
      if (params.to) { w.push("o.placed_at < ?"); p.push(params.to); }
      const rows = await all<any>(ctx.db, `SELECT o.order_number, o.placed_at, o.status, o.source, o.payment_method, o.payment_status, o.customer_name, o.customer_phone, o.pincode,
          o.subtotal_paise, o.discount_paise, o.tax_paise, o.delivery_fee_paise, o.total_paise, o.amount_paid_paise, o.amount_refunded_paise,
          ${pick(ctx.db,
            "(SELECT group_concat(s, '|') FROM (SELECT sku || ' x' || quantity AS s FROM order_items i WHERE i.order_id = o.id ORDER BY i.id))",
            "(SELECT string_agg(sku || ' x' || quantity, '|' ORDER BY i.id) FROM order_items i WHERE i.order_id = o.id)")} AS items
        FROM orders o ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY o.id DESC LIMIT 20000`, ...p);
      const pii = ctx.perms.has("customers:pii");
      return toCsv(rows.map((r) => ({ ...r, customer_phone: pii ? r.customer_phone : maskPhone(r.customer_phone) })));
    }
    case "campaign": {
      requirePerm(ctx, "campaigns:read");
      const rows = await all<any>(ctx.db, `SELECT r.customer_id, cu.name, r.phone_e164, r.status, r.skip_reason, r.error, r.updated_at FROM campaign_recipients r JOIN customers cu ON cu.id = r.customer_id WHERE r.campaign_id = ? ORDER BY r.id`, Number(params.id ?? 0));
      const pii = ctx.perms.has("customers:pii");
      return toCsv(rows.map((r) => ({ ...r, phone_e164: pii ? r.phone_e164 : maskPhone(r.phone_e164) })));
    }
    default:
      throw invalid("Unknown export");
  }
}

/** A photo link the import accepts: https, at most 1000 characters. */
function isPhotoLink(u: string): boolean {
  if (u.length > 1000) return false;
  try {
    return new URL(u).protocol === "https:";
  } catch {
    return false;
  }
}

/** "leashes-collars-and-harnesses" → "Leashes collars and harnesses": the name of a category the import creates. */
function categoryNameFromSlug(slug: string): string {
  const words = slug.split("-").filter(Boolean).join(" ");
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, 80);
}

// ── Product import (one row per variant; upsert by slug + SKU) ──
// A category_slug that no category has yet is created (top level, named from the slug) when the import is applied;
// the preview says so on each of its rows. Staff can rename it or move it under a parent in Categories afterwards.
// image_urls (the product's first row): https photo links separated by |, added after the product's photos; a link it
// already shows is skipped. Nothing is uploaded: the photos stay where the links point.
// status: published or draft. Blank: a new product is a draft and an existing one keeps its status. Publishing follows
// the same rules as the Publish button (an unclassified medicine stays a draft, and the row says why).
export async function importProducts(ctx: Ctx, csv: string, mode: "preview" | "apply") {
  requirePerm(ctx, "catalog:write");
  const rows = parseCsv(csv);
  if (!rows.length) throw invalid("The file has no rows");
  if (rows.length > MAX_ROWS) throw invalid(`Import at most ${MAX_ROWS} rows at a time`);
  const categories = await all<{ id: number; slug: string }>(ctx.db, "SELECT id, slug FROM categories");
  const createdCategories: string[] = [];
  const results: { row: number; sku: string; action: string; error?: string; warning?: string }[] = [];
  const byProduct = new Map<string, { row: number; r: Record<string, string> }[]>();
  rows.forEach((r, i) => {
    const slug = r.product_slug || slugify(r.product_name ?? "");
    if (!byProduct.has(slug)) byProduct.set(slug, []);
    byProduct.get(slug)!.push({ row: i + 2, r });
  });
  for (const [slug, list] of byProduct) {
    const head = list[0].r;
    const err = (row: number, sku: string, error: string) => results.push({ row, sku, action: "error", error });
    const pet = (head.pet_type || "all") as (typeof PET_TYPES)[number];
    const med = (head.medicine_class || "ordinary") as (typeof MEDICINE_CLASSES)[number];
    if (!head.product_name) { list.forEach((x) => err(x.row, x.r.sku, "product_name is required")); continue; }
    if (!PET_TYPES.includes(pet)) { list.forEach((x) => err(x.row, x.r.sku, `pet_type must be one of ${PET_TYPES.join(", ")}`)); continue; }
    if (!MEDICINE_CLASSES.includes(med)) { list.forEach((x) => err(x.row, x.r.sku, `medicine_class must be one of ${MEDICINE_CLASSES.join(", ")}`)); continue; }
    const catSlug = (head.category_slug ?? "").toLowerCase();
    if (catSlug && (!/^[a-z0-9-]+$/.test(catSlug) || categoryNameFromSlug(catSlug).length < 2)) {
      list.forEach((x) => err(x.row, x.r.sku, `category_slug may only hold letters, digits and -: ${head.category_slug}`));
      continue;
    }
    const imageLinks = [...new Set((head.image_urls ?? "").split("|").map((u) => u.trim()).filter(Boolean))];
    const badLink = imageLinks.find((u) => !isPhotoLink(u));
    if (badLink) { list.forEach((x) => err(x.row, x.r.sku, `image_urls: not an https link: ${badLink.slice(0, 120)}`)); continue; }
    if (imageLinks.length > IMAGE_LINKS_MAX) { list.forEach((x) => err(x.row, x.r.sku, `image_urls: at most ${IMAGE_LINKS_MAX} links per product`)); continue; }
    const wantStatus = (head.status ?? "").toLowerCase();
    if (wantStatus && wantStatus !== "published" && wantStatus !== "draft") { list.forEach((x) => err(x.row, x.r.sku, `status must be published or draft, not ${head.status}`)); continue; }
    let category = catSlug ? categories.find((c) => c.slug === catSlug) : null;
    const newCategory = !!catSlug && !category;
    const existing = await first<{ id: number; status: string }>(ctx.db, "SELECT id, status FROM products WHERE slug = ?", slug);
    const currentStatus = existing?.status ?? "draft";
    const statusChange = wantStatus === "published" && currentStatus !== "published" ? "publish" : wantStatus === "draft" && currentStatus === "published" ? "unpublish" : null;
    const variants = [];
    let bad = false;
    for (const { row, r } of list) {
      const mrp = Number(r.mrp_paise), price = Number(r.price_paise);
      if (!r.sku || !/^[A-Za-z0-9._-]+$/.test(r.sku)) { err(row, r.sku, "Invalid or missing sku"); bad = true; continue; }
      if (!Number.isInteger(mrp) || !Number.isInteger(price) || price < 0 || price > mrp) { err(row, r.sku, "mrp_paise/price_paise must be integers (paise) with price ≤ MRP"); bad = true; continue; }
      variants.push({ row, sku: r.sku, title: r.variant_title || "Standard", barcode: r.barcode || null, weight_grams: r.weight_grams ? Number(r.weight_grams) : null, mrp_paise: mrp, price_paise: price, stock_on_hand: r.stock_on_hand ? Math.max(0, Number(r.stock_on_hand)) : 0, low_stock_threshold: r.low_stock_threshold ? Number(r.low_stock_threshold) : 5 });
    }
    if (bad) continue;
    const categoryNote = newCategory ? `New category "${categoryNameFromSlug(catSlug)}" (${catSlug}) ${mode === "preview" ? "will be created" : "created"}` : undefined;
    if (newCategory && mode === "apply") {
      try {
        category = (await manageCategory(ctx, { action: "create", name: categoryNameFromSlug(catSlug), slug: catSlug })) as unknown as { id: number; slug: string };
        categories.push(category);
        createdCategories.push(catSlug);
      } catch (e) {
        variants.forEach((v) => err(v.row, v.sku, `Category ${catSlug} could not be created: ${(e as Error).message}`));
        continue;
      }
    }
    const productData = {
      name: head.product_name, brand: head.brand || null, category_id: category?.id ?? null, pet_type: pet, medicine_class: med,
      hsn_code: head.hsn_code || null, tax_rate_bp: head.tax_rate_bp ? Number(head.tax_rate_bp) : 1800, description: head.description || null,
      tags: head.tags ? head.tags.split("|").map((t) => t.trim()).filter(Boolean) : [],
    };
    const photos = (n: number, done: boolean) => (n ? `${n} photo${n === 1 ? "" : "s"} ${done ? "added" : "will be added"}` : undefined);
    const note = (...parts: (string | undefined)[]) => parts.filter(Boolean).join(". ") || undefined;
    if (mode === "preview") {
      let newLinks = imageLinks.length;
      if (existing && newLinks) {
        const have = new Set(parseImages((await first<{ images: unknown }>(ctx.db, "SELECT images FROM products WHERE id = ?", existing.id))?.images).map((im) => photoUrl(im.url)));
        newLinks = imageLinks.filter((u) => !have.has(u)).length;
      }
      for (const [i, v] of variants.entries()) {
        const ev = await first(ctx.db, `SELECT 1 FROM products p WHERE ${holdsSku(ctx.db, "p")}`, v.sku);
        const stockNote = ev && v.stock_on_hand ? "Stock for existing SKUs is not changed by import (use stock adjustment)" : undefined;
        const statusNote = statusChange === "publish" ? "Will be published" : statusChange === "unpublish" ? "Will be unpublished (draft)" : undefined;
        results.push({ row: v.row, sku: v.sku, action: existing ? (ev ? "update" : "add_variant") : "create", warning: note(categoryNote, i === 0 ? photos(newLinks, false) : undefined, i === 0 ? statusNote : undefined, stockNote) });
      }
      continue;
    }
    /** Publishes or unpublishes as the status column says. A product that may not be published (an unclassified
     * medicine, say) stays a draft, and its first row says why. */
    const applyStatus = async (productId: number): Promise<string | undefined> => {
      if (!statusChange) return undefined;
      try {
        await setProductStatus(ctx, productId, statusChange);
        return statusChange === "publish" ? "Published" : "Unpublished (draft)";
      } catch (e) {
        return `Not published: ${(e as Error).message}`;
      }
    };
    /** Adds the row's photo links; a failure here leaves the product saved and says so on its first row. */
    const addPhotos = async (productId: number): Promise<string | undefined> => {
      if (!imageLinks.length) return undefined;
      try {
        return photos(await addProductImageLinks(ctx, productId, imageLinks, head.product_name), true);
      } catch (e) {
        return `Photos not added: ${(e as Error).message}`;
      }
    };
    try {
      if (!existing) {
        const made = await createProduct(ctx, { ...productData, slug, variants: variants.map(({ row: _r, ...v }) => v) } as any);
        const photoNote = await addPhotos(Number(made.id));
        const statusNote = await applyStatus(Number(made.id));
        variants.forEach((v, i) => results.push({ row: v.row, sku: v.sku, action: "created", warning: note(categoryNote, i === 0 ? photoNote : undefined, i === 0 ? statusNote : undefined) }));
      } else {
        await updateProduct(ctx, existing.id, productData as any);
        const photoNote = await addPhotos(existing.id);
        const done: { row: number; sku: string; action: string }[] = [];
        for (const v of variants) {
          const ev = await findVariant(ctx.db, { sku: v.sku });
          const { row: _r, stock_on_hand, ...data } = v;
          if (ev) await manageVariant(ctx, { action: "update", variant_id: ev.id, data });
          else await manageVariant(ctx, { action: "create", product_id: existing.id, data: { ...data, stock_on_hand } });
          done.push({ row: v.row, sku: v.sku, action: ev ? "updated" : "variant_added" });
        }
        // After the sizes, so a product whose only size was just added can be published.
        const statusNote = await applyStatus(existing.id);
        done.forEach((d, i) => results.push({ ...d, warning: note(categoryNote, i === 0 ? photoNote : undefined, i === 0 ? statusNote : undefined) }));
      }
    } catch (e) {
      variants.forEach((v) => err(v.row, v.sku, (e as Error).message));
    }
  }
  if (mode === "apply") await audit(ctx, { action: "product.import", resourceType: "product", after: { rows: rows.length, errors: results.filter((r) => r.action === "error").length, categories_created: createdCategories } });
  return { mode, rows: rows.length, results: results.sort((a, b) => a.row - b.row), errors: results.filter((r) => r.action === "error").length };
}

// ── Customer import (dedupe by normalized phone; consent is never imported as granted) ──
export async function importCustomers(ctx: Ctx, csv: string, mode: "preview" | "apply") {
  requirePerm(ctx, "customers:write");
  const rows = parseCsv(csv);
  if (!rows.length) throw invalid("The file has no rows");
  if (rows.length > MAX_ROWS) throw invalid(`Import at most ${MAX_ROWS} rows at a time`);
  const seen = new Set<string>();
  const results: { row: number; phone: string | null; action: string; existing_id?: number; error?: string }[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const phone = normalizePhone(r.phone ?? r.mobile ?? r.phone_e164);
    const row = i + 2;
    if (!phone) { results.push({ row, phone: r.phone ?? null, action: "error", error: "Invalid Indian mobile number" }); continue; }
    if (!r.name) { results.push({ row, phone: maskPhone(phone), action: "error", error: "name is required" }); continue; }
    if (seen.has(phone)) { results.push({ row, phone: maskPhone(phone), action: "duplicate_in_file" }); continue; }
    seen.add(phone);
    const existing = await first<{ id: number }>(ctx.db, "SELECT id FROM customers WHERE phone_e164 = ?", phone);
    const tags = r.tags ? r.tags.split("|").map((t) => t.trim()).filter(Boolean) : [];
    if (mode === "preview") { results.push({ row, phone: maskPhone(phone), action: existing ? "exists_merge_tags" : "create", existing_id: existing?.id }); continue; }
    try {
      if (existing) {
        if (tags.length) await manageTags(ctx, { customer_ids: [existing.id], add: tags });
        results.push({ row, phone: maskPhone(phone), action: "existing_tags_added", existing_id: existing.id });
      } else {
        await createCustomer(ctx, { phone, name: r.name, email: r.email || null, notes: r.notes || null, tags, address: undefined });
        if (r.city || r.pincode) await ctx.db.prepare("UPDATE customers SET city = COALESCE(?, city), pincode = COALESCE(?, pincode) WHERE phone_e164 = ?").bind(r.city || null, r.pincode || null, phone).run();
        results.push({ row, phone: maskPhone(phone), action: "created" });
      }
    } catch (e) {
      results.push({ row, phone: maskPhone(phone), action: "error", error: (e as Error).message });
    }
  }
  if (mode === "apply") await audit(ctx, { action: "customer.import", resourceType: "customer", after: { rows: rows.length } });
  return { mode, rows: rows.length, errors: results.filter((r) => r.action === "error").length, results, note: "Imported customers have no WhatsApp consent; they must opt in themselves." };
}
