import { z } from "zod";
import { all, assert, auditStmt, batch, type Ctx, first, paging, pageResult, requirePerm, stmt, greatest, pick } from "../lib/context";
import { invalid, notFound } from "../lib/errors";
import { istDate, nowIso } from "../lib/time";
import type { Db, DbStatement } from "../lib/db";
import { findVariant, HOLDS_ITEM, ID_SPAN, jf, jsonEach, PRODUCT_OF, variantStockStmt } from "../lib/variants";

export const AdjustInput = z.object({
  variant_id: z.number().int().optional(),
  sku: z.string().optional(),
  delta: z.number().int().min(-100_000).max(100_000).refine((n) => n !== 0, "delta cannot be 0").describe("Positive to add stock, negative to remove"),
  reason: z.enum(["receive", "adjustment", "damage", "expiry", "correction", "return"]),
  note: z.string().max(500).optional(),
  batch: z
    .object({ batch_no: z.string().min(1).max(64), expiry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable() })
    .optional()
    .describe("For 'receive': record a batch/lot with expiry (medicine, food)"),
});

async function resolveVariant(ctx: Ctx, ref: { variant_id?: number; sku?: string }) {
  const v = await findVariant(ctx.db, { id: ref.variant_id, sku: ref.sku });
  assert(v, notFound("Variant"));
  return v;
}

/** Nearest expiry among batches that still hold stock; feeds the checkout expiry block. */
export function refreshExpiryStmt(db: Db, variantId: number) {
  return stmt(
    db,
    pick(db,
      `UPDATE products SET variants = (SELECT json_set(products.variants, '$[' || e.key || '].expiry_date',
         (SELECT MIN(expiry_date) FROM inventory_batches WHERE variant_id = CAST(?1 AS INTEGER) AND quantity > 0 AND expiry_date IS NOT NULL))
       FROM json_each(products.variants) AS e WHERE json_extract(e.value, '$.id') = CAST(?1 AS INTEGER))
     WHERE id = ${PRODUCT_OF.replace("?", "?1")}
       AND ${HOLDS_ITEM(db, "variants")}`,
      `UPDATE products SET variants = jsonb_item_patch(variants, CAST(?1 AS BIGINT), jsonb_build_object('expiry_date',
         (SELECT MIN(expiry_date) FROM inventory_batches WHERE variant_id = CAST(?1 AS BIGINT) AND quantity > 0 AND expiry_date IS NOT NULL)))
     WHERE id = ${PRODUCT_OF.replace("?", "?1")}
       AND ${HOLDS_ITEM(db, "variants")}`),
    variantId,
  );
}

/**
 * Manual stock adjustment with reason/history. The products trigger makes a negative or
 * over-reserved result fail atomically (no partial writes, no races).
 */
export async function adjustInventory(ctx: Ctx, input: z.infer<typeof AdjustInput>) {
  requirePerm(ctx, "inventory:write");
  const v = await resolveVariant(ctx, input);
  if (input.reason === "receive" && input.delta < 0) throw invalid("A receipt must add stock");
  const now = nowIso();
  const stmts: DbStatement[] = [
    variantStockStmt(ctx.db, v.id, input.delta, 0, now),
    stmt(ctx.db, "INSERT INTO inventory_movements (variant_id, delta_on_hand, reason, note, actor, created_at) VALUES (?,?,?,?,?,?)", v.id, input.delta, input.reason, input.note ?? null, ctx.actor.label, now),
  ];
  if (input.batch && input.delta > 0) {
    stmts.push(
      stmt(ctx.db, "INSERT INTO inventory_batches (variant_id, batch_no, expiry_date, quantity, received_at, notes) VALUES (?,?,?,?,?,?)", v.id, input.batch.batch_no, input.batch.expiry_date ?? null, input.delta, now, input.note ?? null),
    );
  }
  if (input.batch && input.delta < 0) {
    stmts.push(stmt(ctx.db, `UPDATE inventory_batches SET quantity = ${greatest(ctx.db)}(quantity + ?, 0) WHERE variant_id = ? AND batch_no = ?`, input.delta, v.id, input.batch.batch_no));
  }
  stmts.push(refreshExpiryStmt(ctx.db, v.id));
  stmts.push(
    auditStmt(ctx, {
      action: "inventory.adjust",
      resourceType: "variant",
      resourceId: v.id,
      before: { stock_on_hand: v.stock_on_hand, stock_reserved: v.stock_reserved },
      after: { delta: input.delta, reason: input.reason, note: input.note },
    }),
  );
  await batch(ctx.db, stmts);
  const after = await findVariant(ctx.db, { id: v.id });
  return after && { id: after.id, sku: after.sku, title: after.title, stock_on_hand: after.stock_on_hand, stock_reserved: after.stock_reserved, available: after.stock_on_hand - after.stock_reserved, expiry_date: after.expiry_date };
}

export async function listMovements(ctx: Ctx, input: { variant_id?: number; page?: number; limit?: number }) {
  requirePerm(ctx, "catalog:read");
  const p = paging(input);
  const rows = await all(
    ctx.db,
    `SELECT m.*, ${jf(ctx.db, "sku", "e")} AS sku, ${jf(ctx.db, "title", "e")} AS variant_title, pr.name AS product_name
     FROM inventory_movements m
     LEFT JOIN products pr ON pr.id = m.variant_id / ${ID_SPAN}
     LEFT JOIN ${jsonEach(ctx.db, "pr.variants", "e")} ON ${jf(ctx.db, "id", "e")} = m.variant_id
     ${input.variant_id ? "WHERE m.variant_id = ?" : ""} ORDER BY m.id DESC LIMIT ? OFFSET ?`,
    ...(input.variant_id ? [input.variant_id] : []), p.limit + 1, p.offset,
  );
  return pageResult(rows, p);
}

export async function listBatches(ctx: Ctx, variantId: number) {
  requirePerm(ctx, "catalog:read");
  return all(ctx.db, "SELECT * FROM inventory_batches WHERE variant_id = ? ORDER BY expiry_date IS NULL, expiry_date, id", variantId);
}

export async function lowStock(ctx: Ctx, input: { limit?: number } = {}) {
  requirePerm(ctx, "catalog:read");
  const today = istDate(nowIso());
  const soon = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const rows = await all(
    ctx.db,
    `SELECT v.id AS variant_id, v.sku, v.title, v.product_id, v.product_name, v.product_status AS status,
            v.stock_on_hand, v.stock_reserved, v.stock_on_hand - v.stock_reserved AS available, v.low_stock_threshold, v.expiry_date,
            CASE WHEN v.stock_on_hand - v.stock_reserved <= 0 THEN 'out_of_stock'
                 WHEN v.expiry_date IS NOT NULL AND v.expiry_date < ? THEN 'expired'
                 WHEN v.stock_on_hand - v.stock_reserved <= v.low_stock_threshold THEN 'low_stock'
                 ELSE 'expiring_soon' END AS warning
     FROM product_variants v
     WHERE v.is_active = 1 AND v.product_status != 'archived'
       AND (v.stock_on_hand - v.stock_reserved <= v.low_stock_threshold OR (v.expiry_date IS NOT NULL AND v.expiry_date <= ?))
     ORDER BY available ASC LIMIT ?`,
    today, soon, Math.min(input.limit ?? 100, 500),
  );
  return { items: rows, as_of: nowIso() };
}

export async function inventoryReport(ctx: Ctx) {
  requirePerm(ctx, "reports:read");
  const today = istDate(nowIso());
  const totals = await first(
    ctx.db,
    `SELECT COUNT(*) AS active_skus,
            SUM(v.stock_on_hand) AS units_on_hand,
            SUM(v.stock_reserved) AS units_reserved,
            SUM(v.stock_on_hand * v.price_paise) AS retail_value_paise,
            SUM(CASE WHEN v.stock_on_hand - v.stock_reserved <= 0 THEN 1 ELSE 0 END) AS out_of_stock,
            SUM(CASE WHEN v.stock_on_hand - v.stock_reserved > 0 AND v.stock_on_hand - v.stock_reserved <= v.low_stock_threshold THEN 1 ELSE 0 END) AS low_stock,
            SUM(CASE WHEN v.expiry_date IS NOT NULL AND v.expiry_date < ? THEN 1 ELSE 0 END) AS expired
     FROM product_variants v WHERE v.is_active = 1`,
    today,
  );
  const warnings = await lowStock(ctx, { limit: 50 });
  return { totals, warnings: warnings.items };
}
