import { z } from "zod";
import { patchOf } from "../lib/schema";
import { all, assert, audit, auditStmt, batch, type Ctx, first, paging, pageResult, parseJson, pick, requirePerm, run, stmt } from "../lib/context";
import { AppError, blocked, conflict, invalid, notFound } from "../lib/errors";
import { istDate, nowIso } from "../lib/time";
import { deleteFileStmt } from "../lib/files";
import { commitGithubFiles, deleteGithubFile, githubConfig } from "../lib/github";
import { cleanDescription, DESCRIPTION_MAX } from "../../shared/richText";
import { expandPhotoLinks, isPhotoKey, PHOTO_REPO, photoKey, photoRepoPath, photoUrl, shortenPhotoLinks } from "../../shared/photos";
import { getSettings } from "./settings";
import type { Db, DbStatement } from "../lib/db";
import { findVariant, HOLDS_ITEM, holdsSku, ID_SPAN, itemPatchStmt, jf, jsonEach, jsonLength, LAST_VARIANT_ID, NEXT_ID, parseImages, parseVariants, PRODUCT_OF, variantAppendStmt, variantEach, variantPatchStmt, vf } from "../lib/variants";

export const PET_TYPES = ["dog", "cat", "bird", "fish", "small_animal", "all"] as const;
export const MEDICINE_CLASSES = ["ordinary", "otc", "prescription", "restricted", "unclassified"] as const;
export type MedicineClass = (typeof MEDICINE_CLASSES)[number];

export const isRegulated = (c: string) => c !== "ordinary";

// ── Schemas (shared by admin API and MCP tools) ──
const money = z.number().int().min(0).max(100_000_000);
export const VariantInput = z.object({
  sku: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9._-]+$/, "SKU may contain letters, digits, . _ -"),
  title: z.string().trim().min(1).max(80).describe('Pack/size label, e.g. "3 kg"'),
  barcode: z.string().trim().max(64).optional().nullable(),
  weight_grams: z.number().int().min(0).max(1_000_000).optional().nullable(),
  pack_size: z.number().int().min(1).max(10_000).optional().nullable(),
  mrp_paise: money.describe("MRP in paise (₹1 = 100 paise)"),
  price_paise: money.describe("Selling price in paise, GST inclusive"),
  stock_on_hand: z.number().int().min(0).max(1_000_000).optional().describe("Initial stock (only on create)"),
  low_stock_threshold: z.number().int().min(0).max(100_000).optional(),
  is_active: z.boolean().optional(),
  sort_order: z.number().int().optional(),
});

export const ProductInput = z.object({
  name: z.string().trim().min(2).max(160),
  slug: z.string().trim().max(160).regex(/^[a-z0-9-]*$/).optional(),
  brand: z.string().trim().max(80).optional().nullable(),
  category_id: z.number().int().positive().optional().nullable(),
  pet_type: z.enum(PET_TYPES).default("all"),
  description: z.string().max(DESCRIPTION_MAX).optional().nullable().describe("HTML (headings, bold, lists, tables, links, images, YouTube) or plain text. Unsafe markup is removed when saved."),
  tags: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
  medicine_class: z.enum(MEDICINE_CLASSES).default("ordinary").describe("ordinary = food/supplies. Any other class is a regulated item, blocked until compliance clears it."),
  storage_instructions: z.string().max(1000).optional().nullable(),
  manufacturer: z.string().trim().max(300).optional().nullable().describe("Manufacturer as printed on the pack (name, address, licence number). Shown in the product's details table."),
  hsn_code: z.string().trim().max(12).optional().nullable(),
  tax_rate_bp: z.number().int().min(0).max(2800).default(1800).describe("GST in basis points, e.g. 1800 = 18%"),
  variants: z.array(VariantInput).max(50).optional(),
});
export const ProductPatch = patchOf(ProductInput.omit({ variants: true }));

export const ProductListInput = z.object({
  q: z.string().max(100).optional().describe("Search name, brand, tags or SKU"),
  status: z.enum(["draft", "published", "archived", "any"]).default("any"),
  category_id: z.number().int().optional(),
  pet_type: z.enum(PET_TYPES).optional(),
  brand: z.string().max(80).optional(),
  medicine_class: z.enum(MEDICINE_CLASSES).optional(),
  in_stock: z.boolean().optional(),
  sort: z.enum(["newest", "name", "price_asc", "price_desc"]).default("newest"),
  page: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export function slugify(s: string) {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 120);
}

// Sizes (variants) and photos are JSON arrays inside the product row: see lib/variants.ts. The listing
// columns (min_price_paise, in_stock, primary_image_url, search_text) are kept up to date by the
// database trigger products_json_check on every write.

// ── Categories ──
/** A category row as sent out: its photo (stored short, like product photos) gets the full link back. */
export function withCategoryPhoto<T extends { image_url?: unknown } | null | undefined>(row: T): T {
  return row && typeof row.image_url === "string" ? { ...row, image_url: photoUrl(row.image_url) } : row;
}

export async function listCategories(ctx: Ctx, opts: { include_inactive?: boolean } = {}) {
  const rows = await all<Record<string, unknown>>(
    ctx.db,
    `SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id AND p.status = 'published') AS product_count
     FROM categories c ${opts.include_inactive ? "" : "WHERE c.is_active = 1"} ORDER BY c.sort_order, c.name`,
  );
  return rows.map(withCategoryPhoto);
}

export const CategoryInput = z.object({
  action: z.enum(["create", "update", "deactivate", "activate"]),
  id: z.number().int().optional(),
  name: z.string().trim().min(2).max(80).optional(),
  slug: z.string().regex(/^[a-z0-9-]+$/).optional(),
  description: z.string().max(2000).optional().nullable(),
  parent_id: z.number().int().optional().nullable(),
  image_url: z.string().url().max(500).optional().nullable(),
  sort_order: z.number().int().optional(),
});

export async function manageCategory(ctx: Ctx, input: z.infer<typeof CategoryInput>) {
  requirePerm(ctx, "catalog:write");
  const now = nowIso();
  // A GitHub photo link is stored without its fixed part (shared/photos.ts); other links stay whole.
  if (input.image_url) input = { ...input, image_url: photoKey(input.image_url) };
  if (input.action === "create") {
    assert(input.name, invalid("name is required"));
    const slug = input.slug || slugify(input.name);
    const r = await run(
      ctx.db,
      "INSERT INTO categories (name, slug, description, parent_id, image_url, sort_order, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)",
      input.name, slug, input.description ?? null, input.parent_id ?? null, input.image_url ?? null, input.sort_order ?? 0, now, now,
    );
    const id = r.meta.last_row_id;
    await audit(ctx, { action: "category.create", resourceType: "category", resourceId: id, after: input });
    return withCategoryPhoto(await first(ctx.db, "SELECT * FROM categories WHERE id = ?", id));
  }
  assert(input.id, invalid("id is required"));
  const before = await first(ctx.db, "SELECT * FROM categories WHERE id = ?", input.id);
  assert(before, notFound("Category"));
  if (input.action === "update") {
    await run(
      ctx.db,
      `UPDATE categories SET name = COALESCE(?, name), slug = COALESCE(?, slug), description = ?,
        parent_id = ?, image_url = ?, sort_order = COALESCE(?, sort_order), updated_at = ? WHERE id = ?`,
      input.name ?? null, input.slug ?? null,
      input.description === undefined ? (before as any).description : input.description || null,
      input.parent_id === undefined ? (before as any).parent_id : input.parent_id,
      input.image_url === undefined ? (before as any).image_url : input.image_url || null,
      input.sort_order ?? null, now, input.id,
    );
  } else {
    await run(ctx.db, "UPDATE categories SET is_active = ?, updated_at = ? WHERE id = ?", input.action === "activate" ? 1 : 0, now, input.id);
  }
  const after = await first(ctx.db, "SELECT * FROM categories WHERE id = ?", input.id);
  await audit(ctx, { action: `category.${input.action}`, resourceType: "category", resourceId: input.id, before, after });
  return withCategoryPhoto(after);
}

// ── Products ──
export async function listProducts(ctx: Ctx, input: z.infer<typeof ProductListInput>) {
  requirePerm(ctx, "catalog:read");
  const p = paging(input);
  const where: string[] = [];
  const params: unknown[] = [];
  if (input.status !== "any") { where.push("p.status = ?"); params.push(input.status); }
  if (input.category_id) { where.push("p.category_id = ?"); params.push(input.category_id); }
  if (input.pet_type) { where.push("p.pet_type = ?"); params.push(input.pet_type); }
  if (input.brand) { where.push("p.brand = ?"); params.push(input.brand); }
  if (input.medicine_class) { where.push("p.medicine_class = ?"); params.push(input.medicine_class); }
  if (input.in_stock !== undefined) { where.push("p.in_stock = ?"); params.push(input.in_stock ? 1 : 0); }
  if (input.q) { where.push("p.search_text LIKE ?"); params.push(`%${input.q.toLowerCase().replace(/[%_\\]/g, "")}%`); }
  const order = { newest: "p.id DESC", name: "p.name", price_asc: "p.min_price_paise, p.id", price_desc: "p.min_price_paise DESC, p.id" }[input.sort];
  const rows = await all(
    ctx.db,
    `SELECT p.id, p.slug, p.name, p.brand, p.category_id, c.name AS category_name, p.pet_type, p.status, p.medicine_class,
            p.min_price_paise, p.in_stock, p.primary_image_url, p.updated_at,
            (SELECT SUM(${vf(ctx.db, "stock_on_hand")} - ${vf(ctx.db, "stock_reserved")}) FROM ${variantEach(ctx.db)} WHERE ${vf(ctx.db, "is_active")} = 1) AS available_qty,
            ${jsonLength(ctx.db, "p.variants")} AS variant_count
     FROM products p LEFT JOIN categories c ON c.id = p.category_id
     ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ${order} LIMIT ? OFFSET ?`,
    ...params, p.limit + 1, p.offset,
  );
  return pageResult(rows.map(withPhotoLinks), p);
}

export async function getProduct(ctx: Ctx, ref: { id?: number; slug?: string; sku?: string }): Promise<Record<string, any>> {
  requirePerm(ctx, "catalog:read");
  let product: Record<string, any> | null = null;
  if (ref.id) product = await first(ctx.db, "SELECT * FROM products WHERE id = ?", ref.id);
  else if (ref.slug) product = await first(ctx.db, "SELECT * FROM products WHERE slug = ?", ref.slug);
  else if (ref.sku) product = await first(ctx.db, `SELECT p.* FROM products p WHERE ${holdsSku(ctx.db, "p")}`, ref.sku);
  assert(product, notFound("Product"));
  const [rules, category] = await Promise.all([
    all(ctx.db, "SELECT * FROM reminder_rules WHERE product_id = ?", product.id),
    product.category_id ? first(ctx.db, "SELECT id, name, slug FROM categories WHERE id = ?", product.category_id) : null,
  ]);
  const pid = product.id as number;
  const variants = parseVariants(product.variants).map((v) => ({ ...v, product_id: pid, available: v.stock_on_hand - v.stock_reserved }));
  const images = parseImages(product.images).map(({ id, url, alt, sort_order }) => ({ id, url: photoUrl(url), alt, sort_order }));
  return {
    ...withPhotoLinks(product), description: expandPhotoLinks(product.description as string | null),
    tags: parseJson<string[]>(product.tags, []), category, variants, images, reminder_rules: rules,
  };
}

async function assertPublishable(ctx: Ctx, product: { medicine_class: string; id: number }) {
  if (isRegulated(product.medicine_class)) {
    const s = await getSettings(ctx.db);
    if (product.medicine_class === "unclassified" || product.medicine_class === "restricted") {
      throw blocked("Unclassified or restricted medicine cannot be published. A compliance professional must classify this SKU first.");
    }
    if (!s.compliance.regulated_sales_approved) {
      throw blocked("Regulated (medicine) products stay unpublished until the owner approves regulated sales in Settings → Compliance.");
    }
  }
  const v = await first<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n FROM products p, ${variantEach(ctx.db)} WHERE p.id = ? AND ${vf(ctx.db, "is_active")} = 1`, product.id);
  if (!v?.n) throw invalid("Add at least one active variant (SKU, price) before publishing");
}

export async function createProduct(ctx: Ctx, input: z.infer<typeof ProductInput> & { status?: "draft" | "published" }) {
  requirePerm(ctx, "catalog:write");
  const now = nowIso();
  let slug = input.slug || slugify(input.name);
  if (await first(ctx.db, "SELECT 1 FROM products WHERE slug = ?", slug)) slug = `${slug}-${Date.now().toString(36).slice(-4)}`;
  for (const v of input.variants ?? []) if (v.price_paise > v.mrp_paise) throw invalid(`Price exceeds MRP for SKU ${v.sku}`);
  const r = await run(
    ctx.db,
    `INSERT INTO products (slug, name, brand, category_id, pet_type, description, tags, status, medicine_class, storage_instructions, manufacturer, hsn_code, tax_rate_bp, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?, 'draft', ?,?,?,?,?,?,?)`,
    slug, input.name, input.brand ?? null, input.category_id ?? null, input.pet_type, storedDescription(input.description), JSON.stringify(input.tags ?? []),
    input.medicine_class, input.storage_instructions ?? null, input.manufacturer || null, input.hsn_code ?? null, input.tax_rate_bp, now, now,
  );
  const id = r.meta.last_row_id as number;
  const stmts: DbStatement[] = [];
  for (const v of input.variants ?? []) stmts.push(...insertVariantStmts(ctx, id, v, now));
  stmts.push(auditStmt(ctx, { action: "product.create", resourceType: "product", resourceId: id, after: input }));
  await batch(ctx.db, stmts);
  if (input.status === "published") await setProductStatus(ctx, id, "publish");
  return getProduct(ctx, { id });
}

function insertVariantStmts(ctx: Ctx, productId: number, v: z.infer<typeof VariantInput>, now: string) {
  const out = [
    variantAppendStmt(ctx.db, productId, {
      sku: v.sku, barcode: v.barcode ?? null, title: v.title, weight_grams: v.weight_grams ?? null, pack_size: v.pack_size ?? null,
      mrp_paise: v.mrp_paise, price_paise: v.price_paise, stock_on_hand: v.stock_on_hand ?? 0, stock_reserved: 0,
      low_stock_threshold: v.low_stock_threshold ?? 5, is_active: v.is_active === false ? 0 : 1, sort_order: v.sort_order ?? 0,
      expiry_date: null, created_at: now, updated_at: now,
    }),
  ];
  if (v.stock_on_hand) {
    // The variant the statement above just appended has the product's largest id (same batch = same transaction).
    out.push(
      stmt(ctx.db, `INSERT INTO inventory_movements (variant_id, delta_on_hand, reason, note, actor, created_at) VALUES (${LAST_VARIANT_ID(ctx.db, "?")}, ?, 'receive', 'Opening stock', ?, ?)`, productId, v.stock_on_hand, ctx.actor.label, now),
    );
  }
  return out;
}

export async function updateProduct(ctx: Ctx, id: number, patch: z.infer<typeof ProductPatch>) {
  requirePerm(ctx, "catalog:write");
  const before = await first<Record<string, any>>(ctx.db, "SELECT * FROM products WHERE id = ?", id);
  assert(before, notFound("Product"));
  if (patch.description !== undefined) patch = { ...patch, description: storedDescription(patch.description) };
  const fields: string[] = [];
  const params: unknown[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    fields.push(`${k} = ?`);
    params.push(k === "tags" ? JSON.stringify(v) : v);
  }
  if (!fields.length) return getProduct(ctx, { id });
  // Reclassifying a published product into a regulated class must pass the same gate as publishing.
  if (patch.medicine_class && before.status === "published" && patch.medicine_class !== before.medicine_class) {
    await assertPublishable(ctx, { id, medicine_class: patch.medicine_class });
  }
  if (patch.slug && (await first(ctx.db, "SELECT 1 FROM products WHERE slug = ? AND id != ?", patch.slug, id))) throw conflict("Slug already in use");
  await batch(ctx.db, [
    stmt(ctx.db, `UPDATE products SET ${fields.join(", ")}, updated_at = ? WHERE id = ?`, ...params, nowIso(), id),
    auditStmt(ctx, { action: "product.update", resourceType: "product", resourceId: id, before: pickKeys(before, Object.keys(patch)), after: patch }),
  ]);
  return getProduct(ctx, { id });
}

export async function setProductStatus(ctx: Ctx, id: number, action: "publish" | "unpublish" | "archive" | "unarchive") {
  requirePerm(ctx, "catalog:write");
  const p = await first<Record<string, any>>(ctx.db, "SELECT id, status, medicine_class FROM products WHERE id = ?", id);
  assert(p, notFound("Product"));
  const now = nowIso();
  let status: string;
  if (action === "publish") {
    await assertPublishable(ctx, p as any);
    status = "published";
  } else if (action === "unpublish" || action === "unarchive") status = "draft";
  else status = "archived";
  await batch(ctx.db, [
    stmt(
      ctx.db,
      `UPDATE products SET status = ?, published_at = CASE WHEN ? = 'published' THEN ? ELSE published_at END,
         archived_at = CASE WHEN ? = 'archived' THEN ? ELSE NULL END, updated_at = ? WHERE id = ?`,
      status, status, now, status, now, now, id,
    ),
    auditStmt(ctx, { action: `product.${action}`, resourceType: "product", resourceId: id, before: { status: p.status }, after: { status } }),
  ]);
  return { id, status };
}

/**
 * Publishes (or unpublishes) many products at once, each by the same rules as the Publish button. Products already
 * in that state are left alone; archived ones are skipped (unarchive them first, so a "select all" never brings back
 * an archived product); a product that may not be published (an unclassified medicine, say) is listed with the reason.
 */
export async function bulkSetProductStatus(ctx: Ctx, ids: number[], action: "publish" | "unpublish") {
  requirePerm(ctx, "catalog:write");
  const unique = [...new Set(ids)];
  const rows = await all<{ id: number; name: string; status: string }>(ctx.db, `SELECT id, name, status FROM products WHERE id IN (${unique.map(() => "?").join(",")})`, ...unique);
  const target = action === "publish" ? "published" : "draft";
  const done: number[] = [];
  const unchanged: number[] = [];
  const failed: { id: number; name: string; reason: string }[] = [];
  for (const p of rows) {
    const id = Number(p.id);
    if (p.status === target) unchanged.push(id);
    else if (p.status === "archived") failed.push({ id, name: p.name, reason: "Archived: unarchive it first" });
    else {
      try {
        await setProductStatus(ctx, id, action);
        done.push(id);
      } catch (e) {
        failed.push({ id, name: p.name, reason: (e as Error).message });
      }
    }
  }
  const found = new Set(rows.map((p) => Number(p.id)));
  for (const id of unique) if (!found.has(id)) failed.push({ id, name: `#${id}`, reason: "Product not found" });
  return { action, changed: done.length, unchanged: unchanged.length, failed };
}

export async function duplicateProduct(ctx: Ctx, id: number) {
  requirePerm(ctx, "catalog:write");
  const src = await getProduct(ctx, { id });
  const suffix = Date.now().toString(36).slice(-4).toUpperCase();
  return createProduct(ctx, {
    name: `${src.name} (copy)`,
    brand: src.brand,
    category_id: src.category_id,
    pet_type: src.pet_type,
    description: src.description,
    tags: src.tags,
    medicine_class: src.medicine_class,
    storage_instructions: src.storage_instructions,
    manufacturer: src.manufacturer ?? null,
    hsn_code: src.hsn_code,
    tax_rate_bp: src.tax_rate_bp,
    variants: (src.variants as any[]).map((v) => ({
      sku: `${v.sku}-${suffix}`.slice(0, 64),
      title: v.title,
      barcode: null,
      weight_grams: v.weight_grams,
      pack_size: v.pack_size,
      mrp_paise: v.mrp_paise,
      price_paise: v.price_paise,
      low_stock_threshold: v.low_stock_threshold,
      stock_on_hand: 0,
    })),
  } as any);
}

export const VariantManageInput = z.object({
  action: z.enum(["create", "update", "deactivate", "activate"]),
  product_id: z.number().int().optional(),
  variant_id: z.number().int().optional(),
  data: VariantInput.partial().optional(),
});

export async function manageVariant(ctx: Ctx, input: z.infer<typeof VariantManageInput>) {
  requirePerm(ctx, "catalog:write");
  const now = nowIso();
  if (input.action === "create") {
    assert(input.product_id, invalid("product_id is required"));
    const data = VariantInput.parse(input.data ?? {});
    if (data.price_paise > data.mrp_paise) throw invalid("Price cannot exceed MRP");
    assert(await first(ctx.db, "SELECT 1 FROM products WHERE id = ?", input.product_id), notFound("Product"));
    await batch(ctx.db, [
      ...insertVariantStmts(ctx, input.product_id, data, now),
      auditStmt(ctx, { action: "variant.create", resourceType: "product", resourceId: input.product_id, after: data }),
    ]);
    return findVariant(ctx.db, { sku: data.sku });
  }
  assert(input.variant_id, invalid("variant_id is required"));
  const before = await findVariant(ctx.db, { id: input.variant_id });
  assert(before, notFound("Variant"));
  const stmts: DbStatement[] = [];
  if (input.action === "update") {
    const d = input.data ?? {};
    if ("stock_on_hand" in d) throw invalid("Use adjust_inventory to change stock (keeps a movement history)");
    const mrp = d.mrp_paise ?? before.mrp_paise, price = d.price_paise ?? before.price_paise;
    if (price > mrp) throw invalid("Price cannot exceed MRP");
    const patch: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(d)) {
      if (v === undefined) continue;
      patch[k] = typeof v === "boolean" ? (v ? 1 : 0) : v;
    }
    if (Object.keys(patch).length) stmts.push(variantPatchStmt(ctx.db, input.variant_id, { ...patch, updated_at: now }));
  } else {
    stmts.push(variantPatchStmt(ctx.db, input.variant_id, { is_active: input.action === "activate" ? 1 : 0, updated_at: now }));
  }
  stmts.push(auditStmt(ctx, { action: `variant.${input.action}`, resourceType: "variant", resourceId: input.variant_id, before, after: input.data ?? { action: input.action } }));
  await batch(ctx.db, stmts);
  return findVariant(ctx.db, { id: input.variant_id });
}

// ── Reminder rules (per product, optionally per variant) ──
export const ReminderRuleInput = z.object({
  product_id: z.number().int(),
  variant_id: z.number().int().optional().nullable(),
  is_enabled: z.boolean(),
  duration_days: z.number().int().min(1).max(365).describe("Expected consumption period, e.g. 7, 10, 30"),
  lead_days: z.number().int().min(0).max(30).default(2),
  repeat_allowed: z.boolean().default(false),
  template_name: z.string().max(100).optional().nullable(),
});

export async function setReminderRule(ctx: Ctx, input: z.infer<typeof ReminderRuleInput>) {
  requirePerm(ctx, "catalog:write");
  const p = await first<{ medicine_class: string }>(ctx.db, "SELECT medicine_class FROM products WHERE id = ?", input.product_id);
  assert(p, notFound("Product"));
  if (input.lead_days >= input.duration_days) throw invalid("Lead days must be less than the duration");
  if (input.template_name) {
    const t = await first(ctx.db, "SELECT 1 FROM message_templates WHERE name = ? AND purpose = 'reminder' AND status = 'approved'", input.template_name);
    if (!t) throw invalid("Choose an approved reminder template (Templates → purpose: reminder)");
  }
  await run(
    ctx.db,
    `INSERT INTO reminder_rules (product_id, variant_id, is_enabled, duration_days, lead_days, repeat_allowed, template_name, updated_at)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT (product_id, COALESCE(variant_id, 0)) DO UPDATE SET is_enabled=excluded.is_enabled, duration_days=excluded.duration_days,
       lead_days=excluded.lead_days, repeat_allowed=excluded.repeat_allowed, template_name=excluded.template_name, updated_at=excluded.updated_at`,
    input.product_id, input.variant_id ?? null, input.is_enabled ? 1 : 0, input.duration_days, input.lead_days, input.repeat_allowed ? 1 : 0, input.template_name ?? null, nowIso(),
  );
  await audit(ctx, { action: "reminder_rule.set", resourceType: "product", resourceId: input.product_id, after: input });
  return {
    ...input,
    note: isRegulated(p.medicine_class)
      ? "Medicine product: reminders will be created for internal staff review only and never sent on WhatsApp unless compliance clears it."
      : undefined,
  };
}

/** Resolve the effective rule for a variant (variant override > product rule). */
export async function resolveReminderRules(db: Db, variantIds: number[]) {
  if (!variantIds.length) return new Map<number, any>();
  const rows = await all<any>(
    db,
    // The variant's id gets its own name: "v.id AS variant_id, r.*" let r.variant_id (NULL on a
    // product-wide rule) overwrite it, so product-wide rules were never found.
    `SELECT r.*, v.id AS for_variant_id FROM product_variants v
     JOIN reminder_rules r ON r.product_id = v.product_id AND (r.variant_id = v.id OR r.variant_id IS NULL)
     WHERE v.product_id IN (${variantIds.map(() => PRODUCT_OF).join(",")}) AND v.id IN (${variantIds.map(() => "?").join(",")})
     ORDER BY (r.variant_id IS NULL)`,
    ...variantIds, ...variantIds,
  );
  const map = new Map<number, any>();
  for (const r of rows) {
    const id = Number(r.for_variant_id);
    if (!map.has(id)) map.set(id, r);
  }
  return map;
}

// ── Images: the photo file goes to the GitHub images repository; products.images keeps its link ──
async function productImages(db: Db, productId: number) {
  const row = await first<{ images: string }>(db, "SELECT images FROM products WHERE id = ?", productId);
  return parseImages(row?.images).map(({ id, url, alt, sort_order }) => ({ id, url: photoUrl(url), alt, sort_order }));
}

/** Most files one save may commit together (the admin sends more in further groups). */
export const PHOTO_COMMIT_MAX = 20;
export const ProductFilesInput = z.object({
  product_id: z.number().int().positive(),
  files: z
    .array(z.object({ path: z.string().max(200), sha: z.string().regex(/^[0-9a-f]{40}$/), alt: z.string().max(300).optional().nullable() }))
    .min(1)
    .max(PHOTO_COMMIT_MAX),
});

/**
 * Adds a product's new photos and description pictures to the images repository in ONE commit (their contents
 * were sent before as blobs, one request each: routes/admin.ts /products/:id/photo-files), then the photos to
 * products.images in one batch. Description pictures (d-… names) are not gallery photos: the description holds
 * their links. Only names the upload route gives, inside this product's folder, are accepted.
 * Returns the product's photos and each file's public link.
 */
export async function commitProductFiles(ctx: Ctx, input: z.infer<typeof ProductFilesInput>) {
  requirePerm(ctx, "catalog:write");
  const { product_id: productId, files } = input;
  assert(await first(ctx.db, "SELECT 1 FROM products WHERE id = ?", productId), notFound("Product"));
  const name = new RegExp(`^${PHOTO_REPO.folder}/${productId}/(d-)?[0-9a-z]+-[0-9a-z]{6}\\.(?:jpg|png|webp|avif)$`);
  for (const f of files) if (!name.test(f.path)) throw invalid("That photo does not belong to this product; upload it again");
  if (new Set(files.map((f) => f.path)).size !== files.length) throw invalid("The same photo was sent twice");
  const photos = files.filter((f) => !f.path.slice(f.path.lastIndexOf("/") + 1).startsWith("d-"));
  const pictures = files.filter((f) => !photos.includes(f));
  const n = files.length;
  await commitGithubFiles(ctx.env, files.map((f) => ({ path: f.path, sha: f.sha })), `Add ${n} ${n === 1 ? "picture" : "pictures"} for product ${productId}`);
  const keyOf = (path: string) => path.slice(PHOTO_REPO.folder.length + 1); // stored short: "<id>/<name>"
  const now = nowIso();
  try {
    await batch(ctx.db, [
      ...photos.map((f) =>
        stmt(
          ctx.db,
          pick(ctx.db,
            `UPDATE products SET images = json_insert(images, '$[#]', json_object(
             'id', ${NEXT_ID(ctx.db, "images")}, 'url', ?, 'alt', ?, 'label', NULL, 'file_key', NULL,
             'github_sha', ?,
             'sort_order', COALESCE((SELECT MAX(json_extract(value, '$.sort_order')) FROM json_each(products.images)), 0) + 1,
             'created_at', ?)) WHERE id = ?`,
            `UPDATE products SET images = images || jsonb_build_array(jsonb_build_object(
             'id', ${NEXT_ID(ctx.db, "images")}, 'url', CAST(? AS TEXT), 'alt', CAST(? AS TEXT), 'label', NULL::text, 'file_key', NULL::text,
             'github_sha', CAST(? AS TEXT),
             'sort_order', COALESCE((SELECT MAX((x.value->>'sort_order')::bigint) FROM jsonb_array_elements(products.images) AS x(value)), 0) + 1,
             'created_at', CAST(? AS TEXT))) WHERE id = ?`),
          keyOf(f.path), f.alt?.replace(/\s+/g, " ").trim().slice(0, 200) || null, f.sha, now, productId,
        ),
      ),
      ...(photos.length ? [auditStmt(ctx, { action: "product.image_add", resourceType: "product", resourceId: productId, after: { urls: photos.map((f) => keyOf(f.path)) } })] : []),
      ...(pictures.length ? [auditStmt(ctx, { action: "product.description_image_add", resourceType: "product", resourceId: productId, after: { urls: pictures.map((f) => keyOf(f.path)) } })] : []),
    ]);
  } catch (e) {
    // The links could not be saved: take the files out again (one commit), so the repository keeps no strays.
    await commitGithubFiles(ctx.env, files.map((f) => ({ path: f.path, sha: null })), `Undo picture upload for product ${productId}`).catch(() => undefined);
    throw e;
  }
  return { images: await productImages(ctx.db, productId), files: files.map((f) => ({ path: f.path, url: photoUrl(keyOf(f.path)) })) };
}

/** Removes the link first, then the file on GitHub (a failure there only leaves an unused file behind). */
/** Most photo links one product import row may add. */
export const IMAGE_LINKS_MAX = 20;

/**
 * Adds photos that are already on the web (https links, such as the product import's image_urls column) after a
 * product's current photos, in the given order. Nothing is uploaded. A link the product already shows is skipped,
 * so importing the same file twice adds nothing. A link into the store's photo repo is stored short, like an
 * uploaded photo (shared/photos.ts); any other link is stored whole. Returns how many photos were added.
 */
export async function addProductImageLinks(ctx: Ctx, productId: number, urls: string[], alt?: string | null): Promise<number> {
  requirePerm(ctx, "catalog:write");
  const row = await first<{ images: unknown }>(ctx.db, "SELECT images FROM products WHERE id = ?", productId);
  assert(row, notFound("Product"));
  const have = new Set(parseImages(row.images).map((im) => photoUrl(im.url)));
  const add = [...new Set(urls)].filter((u) => !have.has(u));
  if (!add.length) return 0;
  const now = nowIso();
  await batch(ctx.db, [
    ...add.map((url) =>
      stmt(
        ctx.db,
        pick(ctx.db,
          `UPDATE products SET images = json_insert(images, '$[#]', json_object(
           'id', ${NEXT_ID(ctx.db, "images")}, 'url', ?, 'alt', ?, 'label', NULL, 'file_key', NULL, 'github_sha', NULL,
           'sort_order', COALESCE((SELECT MAX(json_extract(value, '$.sort_order')) FROM json_each(products.images)), 0) + 1,
           'created_at', ?)) WHERE id = ?`,
          `UPDATE products SET images = images || jsonb_build_array(jsonb_build_object(
           'id', ${NEXT_ID(ctx.db, "images")}, 'url', CAST(? AS TEXT), 'alt', CAST(? AS TEXT), 'label', NULL::text, 'file_key', NULL::text,
           'github_sha', NULL::text,
           'sort_order', COALESCE((SELECT MAX((x.value->>'sort_order')::bigint) FROM jsonb_array_elements(products.images) AS x(value)), 0) + 1,
           'created_at', CAST(? AS TEXT))) WHERE id = ?`),
        photoKey(url), alt ?? null, now, productId,
      ),
    ),
    auditStmt(ctx, { action: "product.image_add", resourceType: "product", resourceId: productId, after: { links: add.map(photoKey) } }),
  ]);
  return add.length;
}

export async function removeProductImage(ctx: Ctx, imageId: number) {
  requirePerm(ctx, "catalog:write");
  const img = await first<{ product_id: number; url: string; file_key: string | null; github_path: string | null; github_sha: string | null }>(
    ctx.db,
    `SELECT p.id AS product_id, ${jf(ctx.db, "url", "e")} AS url, ${jf(ctx.db, "file_key", "e")} AS file_key, ${jf(ctx.db, "github_path", "e")} AS github_path,
            ${jf(ctx.db, "github_sha", "e")} AS github_sha
     FROM products p, ${jsonEach(ctx.db, "p.images", "e")}
     WHERE p.id = ${PRODUCT_OF} AND ${jf(ctx.db, "id", "e")} = CAST(? AS BIGINT)`,
    imageId, imageId,
  );
  assert(img, notFound("Image"));
  await batch(ctx.db, [
    stmt(
      ctx.db,
      pick(ctx.db,
        `UPDATE products SET images = (SELECT json_remove(products.images, '$[' || e.key || ']') FROM json_each(products.images) AS e
                                     WHERE json_extract(e.value, '$.id') = CAST(?1 AS INTEGER))
         WHERE id = ?2 AND ${HOLDS_ITEM(ctx.db, "images")}`,
        `UPDATE products SET images = jsonb_item_remove(images, CAST(?1 AS BIGINT)) WHERE id = ?2 AND ${HOLDS_ITEM(ctx.db, "images")}`),
      imageId, img.product_id,
    ),
    ...(img.file_key ? [deleteFileStmt(ctx.db, img.file_key)] : []),
    auditStmt(ctx, { action: "product.image_remove", resourceType: "product", resourceId: img.product_id, before: { image_id: imageId } }),
  ]);
  const githubPath = img.github_path ?? (isPhotoKey(img.url) ? photoRepoPath(img.url) : null);
  if (githubPath && img.github_sha) {
    await deleteGithubFile(ctx.env, githubPath, img.github_sha, `Remove photo of product ${img.product_id}`).catch((e) =>
      console.error("github photo delete failed", githubPath, e instanceof Error ? e.message : e),
    );
  }
  return { removed: imageId };
}

/** Sets a photo's alt text: what screen readers say, and what shows if the picture can't load. Empty = the product name. */
export async function setProductImageAlt(ctx: Ctx, imageId: number, alt: string) {
  requirePerm(ctx, "catalog:write");
  const img = await first<{ product_id: number; alt: string | null }>(
    ctx.db,
    `SELECT p.id AS product_id, ${jf(ctx.db, "alt", "e")} AS alt FROM products p, ${jsonEach(ctx.db, "p.images", "e")}
     WHERE p.id = ${PRODUCT_OF} AND ${jf(ctx.db, "id", "e")} = CAST(? AS BIGINT)`,
    imageId, imageId,
  );
  assert(img, notFound("Image"));
  const text = alt.replace(/\s+/g, " ").trim().slice(0, 200);
  if ((img.alt ?? "") === text) return { id: imageId, alt: text };
  await batch(ctx.db, [
    itemPatchStmt(ctx.db, "images", imageId, { alt: text }),
    auditStmt(ctx, { action: "product.image_alt", resourceType: "product", resourceId: Number(img.product_id), before: { image_id: imageId, alt: img.alt }, after: { alt: text } }),
  ]);
  return { id: imageId, alt: text };
}

/** GitHub calls one delete may make (Free plan: 50 subrequests per request). Photos past this stay in the repo, unlinked. */
const GITHUB_DELETE_BUDGET = 40;

/**
 * Deletes products for good: sizes, photos, stock batches and stock history, reminder rules, and the collection,
 * related-product and attribute links. One read and one batch for all of them.
 * A product that is in an order is kept, because orders and invoices point at it (archive it instead); it comes back
 * in `kept` with the reason. Scheduled reminders for its sizes are cancelled.
 * Photo files in the images repository (only the product's own folder) are deleted afterwards; a GitHub failure does
 * not undo the delete, it is counted in `photos_left_on_github`.
 */
export async function deleteProducts(ctx: Ctx, ids: number[]) {
  requirePerm(ctx, "catalog:delete");
  const unique = [...new Set(ids)];
  if (!unique.length) return { deleted: [] as number[], kept: [] as { id: number; name: string; reason: string }[], photos_left_on_github: 0 };
  const marks = (n: number) => Array.from({ length: n }, () => "?").join(",");
  const rows = await all<{ id: number; name: string; slug: string; status: string; images: unknown; variants: unknown; orders: number | string }>(
    ctx.db,
    `SELECT p.id, p.name, p.slug, p.status, p.images, p.variants,
            (SELECT COUNT(*) FROM order_items oi WHERE oi.variant_id BETWEEN p.id * ${ID_SPAN} + 1 AND p.id * ${ID_SPAN} + ${ID_SPAN - 1}) AS orders
     FROM products p WHERE p.id IN (${marks(unique.length)})`,
    ...unique,
  );
  const kept: { id: number; name: string; reason: string }[] = [];
  const gone: typeof rows = [];
  for (const r of rows) {
    const n = Number(r.orders);
    if (n > 0) kept.push({ id: Number(r.id), name: r.name, reason: `In ${n} order${n === 1 ? "" : "s"}, so orders and invoices still need it: archive it instead` });
    else gone.push(r);
  }
  const found = new Set(rows.map((r) => Number(r.id)));
  for (const id of unique) if (!found.has(id)) kept.push({ id, name: `#${id}`, reason: "Product not found" });
  if (!gone.length) return { deleted: [] as number[], kept, photos_left_on_github: 0 };

  const goneIds = gone.map((r) => Number(r.id));
  const m = marks(goneIds.length);
  const now = nowIso();
  const photos = gone.map((r) => ({ id: Number(r.id), images: parseImages(r.images) }));
  await batch(ctx.db, [
    stmt(ctx.db, `DELETE FROM product_related WHERE product_id IN (${m}) OR related_product_id IN (${m})`, ...goneIds, ...goneIds),
    stmt(ctx.db, `DELETE FROM product_collection_items WHERE product_id IN (${m})`, ...goneIds),
    stmt(ctx.db, `DELETE FROM product_attribute_values WHERE product_id IN (${m})`, ...goneIds),
    stmt(ctx.db, `DELETE FROM reminder_rules WHERE product_id IN (${m})`, ...goneIds),
    ...goneIds.flatMap((id) => {
      const lo = id * ID_SPAN + 1, hi = id * ID_SPAN + ID_SPAN - 1;
      return [
        stmt(ctx.db, "DELETE FROM inventory_movements WHERE variant_id BETWEEN ? AND ?", lo, hi),
        stmt(ctx.db, "DELETE FROM inventory_batches WHERE variant_id BETWEEN ? AND ?", lo, hi),
        stmt(
          ctx.db,
          "UPDATE reminders SET status = 'cancelled', status_reason = 'product_deleted', updated_at = ? WHERE status IN ('scheduled','paused') AND variant_id BETWEEN ? AND ?",
          now, lo, hi,
        ),
      ];
    }),
    ...photos.flatMap((p) => p.images.filter((i) => i.file_key).map((i) => deleteFileStmt(ctx.db, i.file_key!))),
    stmt(ctx.db, `DELETE FROM products WHERE id IN (${m})`, ...goneIds),
    ...gone.map((r) =>
      auditStmt(ctx, {
        action: "product.delete", resourceType: "product", resourceId: Number(r.id),
        before: { name: r.name, slug: r.slug, status: r.status, skus: parseVariants(r.variants).map((v) => v.sku) },
      }),
    ),
  ]);

  // Photo files: only those in the product's own folder (products/<id>/…), never another product's.
  const files = photos.flatMap((p) =>
    p.images
      .filter((i) => i.github_sha)
      .map((i) => ({ id: p.id, sha: i.github_sha!, path: i.github_path ?? (isPhotoKey(i.url) && i.url.startsWith(`${p.id}/`) ? photoRepoPath(i.url) : null) }))
      .filter((f): f is { id: number; sha: string; path: string } => !!f.path && f.path.startsWith(photoRepoPath(`${f.id}/`))),
  );
  let left = 0;
  let stop = !githubConfig(ctx.env);
  for (const [n, f] of files.entries()) {
    if (stop || n >= GITHUB_DELETE_BUDGET) {
      left++;
      continue;
    }
    await deleteGithubFile(ctx.env, f.path, f.sha, `Remove photo of deleted product ${f.id}`).catch((e) => {
      left++;
      console.error("github photo delete failed", f.path, e instanceof Error ? e.message : e);
      // No point trying the rest when the token or the hourly limit is the problem.
      if (e instanceof AppError && (e.code === "NOT_CONFIGURED" || e.code === "RATE_LIMITED")) stop = true;
    });
  }
  return { deleted: goneIds, kept, photos_left_on_github: left };
}

/** Deletes one product (see deleteProducts); one that is in an order is refused with the reason. */
export async function deleteProduct(ctx: Ctx, id: number) {
  const r = await deleteProducts(ctx, [id]);
  if (!r.deleted.length) {
    const why = r.kept[0]?.reason ?? "Product not found";
    throw why === "Product not found" ? notFound("Product") : conflict(why);
  }
  return { deleted: id, photos_left_on_github: r.photos_left_on_github };
}

// ── Storefront (public, published only) ──
export const PublicListInput = z.object({
  q: z.string().max(100).optional(),
  category: z.string().max(120).optional(),
  pet: z.enum(PET_TYPES).optional(),
  brand: z.string().max(80).optional(),
  min_price: z.coerce.number().int().min(0).optional(),
  max_price: z.coerce.number().int().min(0).optional(),
  in_stock: z.enum(["1", "true", "0", "false"]).transform((v) => v === "1" || v === "true").optional(),
  /** Only products with a size priced below its MRP (the storefront's "Offers"). */
  offers: z.enum(["1", "true", "0", "false"]).transform((v) => v === "1" || v === "true").optional(),
  sort: z.enum(["popular", "newest", "price_asc", "price_desc", "name"]).default("popular"),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(48).optional(),
});

/**
 * Extra columns for product cards: the pack size sold at the lowest price ("3 kg"), how many sizes there
 * are, and a "few left" signal (1 to 5 units across sizes; exact stock is never published).
 */
const cardCols = (db: Db) => `(SELECT MAX(${vf(db, "mrp_paise")}) FROM ${variantEach(db)} WHERE ${vf(db, "is_active")} = 1 AND ${vf(db, "price_paise")} = p.min_price_paise) AS mrp_paise,
            (SELECT ${vf(db, "title")} FROM ${variantEach(db)} WHERE ${vf(db, "is_active")} = 1 AND ${vf(db, "price_paise")} = p.min_price_paise ORDER BY ${vf(db, "sort_order")}, ${vf(db, "id")} LIMIT 1) AS pack_title,
            (SELECT COUNT(*) FROM ${variantEach(db)} WHERE ${vf(db, "is_active")} = 1) AS variant_count,
            COALESCE((SELECT SUM(${pick(db, "max", "GREATEST")}(${vf(db, "stock_on_hand")} - ${vf(db, "stock_reserved")}, 0)) FROM ${variantEach(db)} WHERE ${vf(db, "is_active")} = 1), 0) BETWEEN 1 AND 5 AS few_left`;

/**
 * Product cards for the storefront. The page of products is chosen first (inner query, following an index
 * where the order allows), and only then are the card columns worked out from each card's variants JSON:
 * computing them before the sort would open the variants of every matching product (D1 bills each as rows read).
 */
function cardQuery(db: Db, where: string[], order: string, limit: number, offset: number) {
  return `SELECT p.id, p.slug, p.name, p.brand, p.pet_type, p.min_price_paise, p.in_stock, p.primary_image_url, p.medicine_class,
            ${cardCols(db)},
            c.slug AS category_slug, c.name AS category_name
     FROM (SELECT p.id, p.slug, p.name, p.brand, p.pet_type, p.min_price_paise, p.in_stock, p.primary_image_url, p.medicine_class,
                  p.variants, p.category_id, p.sold_qty, p.published_at
           FROM products p WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ${limit} OFFSET ${offset}) AS p
     LEFT JOIN categories c ON c.id = p.category_id
     ORDER BY ${order}`;
}

/** Regulated items are visible only when the owner has approved regulated sales (launch gate). */
async function regulatedFilter(db: Db) {
  const s = await getSettings(db);
  return s.compliance.regulated_sales_approved ? "p.medicine_class IN ('ordinary','otc','prescription')" : "p.medicine_class = 'ordinary'";
}

export async function publicListProducts(db: Db, input: z.infer<typeof PublicListInput>) {
  const p = paging({ ...input, limit: input.limit ?? 24 }, 48);
  const where = ["p.status = 'published'", await regulatedFilter(db)];
  const params: unknown[] = [];
  if (input.category) {
    where.push("p.category_id IN (SELECT id FROM categories WHERE slug = ? OR parent_id = (SELECT id FROM categories WHERE slug = ?))");
    params.push(input.category, input.category);
  }
  if (input.pet) { where.push("(p.pet_type = ? OR p.pet_type = 'all')"); params.push(input.pet); }
  if (input.brand) { where.push("p.brand = ?"); params.push(input.brand); }
  if (input.min_price !== undefined) { where.push("p.min_price_paise >= ?"); params.push(input.min_price); }
  if (input.max_price !== undefined) { where.push("p.min_price_paise <= ?"); params.push(input.max_price); }
  if (input.in_stock) where.push("p.in_stock = 1");
  if (input.offers) where.push(`EXISTS (SELECT 1 FROM ${variantEach(db)} WHERE ${vf(db, "is_active")} = 1 AND ${vf(db, "mrp_paise")} > ${vf(db, "price_paise")})`);
  if (input.q) { where.push("p.search_text LIKE ?"); params.push(`%${input.q.toLowerCase().replace(/[%_\\]/g, "")}%`); }
  // popular and newest follow indexes (idx_products_popular / idx_products_newest), so a page reads ~limit rows.
  const order = {
    popular: "p.in_stock DESC, p.sold_qty DESC, p.id DESC",
    newest: "p.published_at DESC",
    price_asc: "p.min_price_paise, p.id",
    price_desc: "p.min_price_paise DESC, p.id",
    name: "p.name",
  }[input.sort];
  const rows = await all(db, cardQuery(db, where, order, p.limit + 1, p.offset), ...params);
  return pageResult(rows.map(withPhotoLinks), p);
}

/** Facets change only when the catalogue does; one scan feeds all three and is kept for a few minutes per isolate. */
const FACETS_TTL_MS = 5 * 60_000;
const facetsCache = new Map<string, { at: number; rf: string; value: unknown }>();

export async function publicFacets(db: Db) {
  const rf = await regulatedFilter(db);
  const hit = facetsCache.get(db.scope);
  if (hit && hit.rf === rf && Date.now() - hit.at < FACETS_TTL_MS) return hit.value;
  const rows = await all<{ brand: string | null; pet_type: string; n: number; min: number | null; max: number | null }>(
    db,
    `SELECT brand, pet_type, COUNT(*) AS n, MIN(min_price_paise) AS min, MAX(min_price_paise) AS max
     FROM products p WHERE status = 'published' AND ${rf} GROUP BY brand, pet_type`,
  );
  const brands = new Map<string, number>();
  const pets = new Map<string, number>();
  let min: number | null = null;
  let max: number | null = null;
  for (const r of rows) {
    if (r.brand != null) brands.set(r.brand, (brands.get(r.brand) ?? 0) + r.n);
    pets.set(r.pet_type, (pets.get(r.pet_type) ?? 0) + r.n);
    if (r.min != null && (min == null || r.min < min)) min = r.min;
    if (r.max != null && (max == null || r.max > max)) max = r.max;
  }
  const value = {
    brands: [...brands].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([brand, n]) => ({ brand, n })),
    pets: [...pets].map(([pet_type, n]) => ({ pet_type, n })),
    price: { min, max },
  };
  facetsCache.set(db.scope, { at: Date.now(), rf, value });
  return value;
}

export async function publicGetProduct(db: Db, slug: string) {
  const rf = await regulatedFilter(db);
  const p = await first<Record<string, any>>(
    db,
    `SELECT p.*, c.name AS category_name, c.slug AS category_slug FROM products p LEFT JOIN categories c ON c.id = p.category_id
     WHERE p.slug = ? AND p.status = 'published' AND ${rf}`,
    slug,
  );
  if (!p) return null;
  const today = istDate(nowIso());
  const variants = parseVariants(p.variants)
    .filter((v) => v.is_active === 1)
    .sort((a, b) => a.sort_order - b.sort_order || a.price_paise - b.price_paise)
    .map(({ id, sku, title, weight_grams, pack_size, mrp_paise, price_paise, expiry_date, stock_on_hand, stock_reserved }) => ({
      id, sku, title, weight_grams, pack_size, mrp_paise, price_paise, expiry_date, available: Math.max(stock_on_hand - stock_reserved, 0),
    }));
  const images = parseImages(p.images).map(({ url, alt, label }) => ({ url: photoUrl(url), alt, label }));
  // Same category first, then the same pet; each part follows an index (idx_products_related_*).
  const base = ["p.status = 'published'", rf, "p.id != ?"];
  const related = p.category_id ? await all<any>(db, cardQuery(db, [...base, "p.category_id = ?"], "p.in_stock DESC, p.id DESC", 8, 0), p.id, p.category_id) : [];
  if (related.length < 8) {
    const more = await all<any>(db, cardQuery(db, [...base, "p.pet_type = ?", "p.category_id IS DISTINCT FROM ?"], "p.in_stock DESC, p.id DESC", 8 - related.length, 0), p.id, p.pet_type, p.category_id);
    related.push(...more);
  }
  // Refill reminder timing per pack (variant rule over product rule), so the page shows the dates the
  // real reminder will use. Never for medicines: those reminders stay internal.
  const rules = isRegulated(p.medicine_class) ? new Map<number, any>() : await resolveReminderRules(db, variants.map((v) => v.id));
  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    brand: p.brand,
    pet_type: p.pet_type,
    description: expandPhotoLinks(p.description as string | null),
    subtitle: p.subtitle ?? null,
    ingredients: p.ingredients ?? null,
    ingredients_note: p.ingredients_note ?? null,
    feeding_guide: p.feeding_guide ?? null,
    tags: parseJson<string[]>(p.tags, []),
    category: p.category_id ? { name: p.category_name, slug: p.category_slug } : null,
    medicine_class: p.medicine_class,
    requires_prescription: p.medicine_class === "prescription",
    storage_instructions: p.storage_instructions,
    manufacturer: p.manufacturer ?? null,
    tax_rate_bp: p.tax_rate_bp,
    images,
    variants: variants.map((v) => ({
      ...v,
      // Never expose exact stock publicly beyond "low" signalling.
      available: undefined,
      in_stock: v.available > 0 && !(v.expiry_date && v.expiry_date < today),
      low_stock: v.available > 0 && v.available <= 5,
      expiry_date: v.expiry_date,
      expired: !!(v.expiry_date && v.expiry_date < today),
      reminder: rules.get(v.id)?.is_enabled ? { days: Number(rules.get(v.id).duration_days), lead_days: Number(rules.get(v.id).lead_days) } : null,
    })),
    related: related.map(withPhotoLinks),
  };
}

/** A row with primary_image_url as stored → with the full link (src/shared/photos.ts). */
export function withPhotoLinks<T extends Record<string, any>>(row: T): T {
  return row && typeof row.primary_image_url === "string" ? { ...row, primary_image_url: photoUrl(row.primary_image_url) } : row;
}

/** Description as sent by the admin, MCP or CSV import → as stored: cleaned, GitHub photo links shortened. */
function storedDescription(s: string | null | undefined) {
  return shortenPhotoLinks(cleanDescription(expandPhotoLinks(s)));
}

function pickKeys(obj: Record<string, any>, keys: string[]) {
  const o: Record<string, any> = {};
  for (const k of keys) o[k] = obj[k];
  return o;
}
