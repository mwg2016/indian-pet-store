import { z } from "zod";
import { patchOf } from "../lib/schema";
import { all, assert, auditStmt, batch, type Ctx, first, parseJson, requirePerm, run, stmt } from "../lib/context";
import { holdsVariant, jsonValues, variantJoin } from "../lib/variants";
import { invalid, notFound } from "../lib/errors";
import { istDate, nowIso } from "../lib/time";
import { photoUrl } from "../../shared/photos";
import type { Db } from "../lib/db";

export const DiscountInput = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{3,30}$/).optional().nullable().describe("Coupon code; omit for an automatic discount"),
  name: z.string().trim().min(2).max(100),
  type: z.enum(["percent", "fixed"]),
  value: z.number().int().positive().describe("percent: basis points (1000 = 10%); fixed: paise"),
  max_discount_paise: z.number().int().positive().optional().nullable(),
  min_order_paise: z.number().int().min(0).default(0),
  starts_at: z.string().datetime().optional().nullable(),
  ends_at: z.string().datetime().optional().nullable(),
  is_automatic: z.boolean().default(false),
  is_active: z.boolean().default(true),
  stackable: z.boolean().default(false),
  usage_limit: z.number().int().positive().optional().nullable(),
  per_customer_limit: z.number().int().positive().optional().nullable(),
  eligibility: z
    .object({
      product_ids: z.array(z.number().int()).optional(),
      category_ids: z.array(z.number().int()).optional(),
      group_ids: z.array(z.number().int()).optional(),
    })
    .default({}),
  exclude_regulated: z.boolean().default(true).describe("Never discount regulated medicine lines (recommended)"),
  gift_variant_id: z.number().int().positive().optional().nullable().describe("Makes this a free gift: one unit of this variant is added to the order at Rs 0 when the conditions match. Needs is_automatic; type and value are ignored (send fixed, 1)"),
});
export const DiscountPatch = patchOf(DiscountInput);

function validate(d: Partial<z.infer<typeof DiscountInput>>) {
  if (d.type === "percent" && d.value !== undefined && d.value > 10000) throw invalid("Percent discount cannot exceed 100% (10000 bp)");
  if (d.is_automatic === false && !d.code) throw invalid("A non-automatic discount needs a coupon code");
  if (d.gift_variant_id && (!d.is_automatic || d.code)) throw invalid("A free gift is automatic and has no coupon code");
  if (d.starts_at && d.ends_at && d.starts_at >= d.ends_at) throw invalid("ends_at must be after starts_at");
}

/** Gift variants by id, with what the rules need: name, free stock and whether it may be given away. */
export async function giftVariants(db: Db, ids: number[]) {
  if (!ids.length) return [];
  const rows = await all<any>(
    db,
    `SELECT v.id AS variant_id, v.sku, v.title, v.mrp_paise, v.is_active, v.expiry_date, v.stock_on_hand - v.stock_reserved AS available,
            p.id AS product_id, p.name, p.status, p.category_id, p.medicine_class, p.hsn_code, p.tax_rate_bp, p.primary_image_url
     FROM products p ${variantJoin()} WHERE ${holdsVariant("p", ids.length)} AND v.id IN (${ids.map(() => "?").join(",")})`,
    ...ids, ...ids,
  );
  const today = istDate(nowIso());
  // A draft product is fine: some gifts are not for sale. Medicine never is.
  return rows.map((r) => ({ ...r, allowed: r.status !== "archived" && !!r.is_active && r.medicine_class === "ordinary" && !(r.expiry_date && r.expiry_date < today) }));
}

async function checkGift(db: Db, id: number | null | undefined) {
  if (!id) return;
  const [v] = await giftVariants(db, [id]);
  if (!v) throw invalid("The gift product was not found");
  if (v.medicine_class !== "ordinary") throw invalid("Medicine cannot be given as a free gift");
  if (!v.allowed) throw invalid("The gift product is archived, inactive or expired");
}

export async function listDiscounts(ctx: Ctx, input: { active_only?: boolean } = {}) {
  requirePerm(ctx, "discounts:read");
  const rows = await all<any>(ctx.db, `SELECT * FROM discount_codes ${input.active_only ? "WHERE is_active = 1" : ""} ORDER BY id DESC LIMIT 200`);
  const gifts = await giftVariants(ctx.db, [...new Set(rows.map((r) => r.gift_variant_id).filter(Boolean))] as number[]);
  return rows.map((r) => {
    const g = r.gift_variant_id ? gifts.find((x) => x.variant_id === r.gift_variant_id) : null;
    return { ...r, eligibility: parseJson(r.eligibility, {}), gift: g ? { product_id: g.product_id, product_name: g.name, variant_title: g.title, available: g.available, allowed: g.allowed } : null };
  });
}

export async function createDiscount(ctx: Ctx, input: z.infer<typeof DiscountInput>) {
  requirePerm(ctx, "discounts:write");
  validate(input);
  await checkGift(ctx.db, input.gift_variant_id);
  const now = nowIso();
  const r = await run(
    ctx.db,
    `INSERT INTO discount_codes (code, name, type, value, max_discount_paise, min_order_paise, starts_at, ends_at, is_automatic, is_active, stackable, usage_limit, per_customer_limit, eligibility, exclude_regulated, gift_variant_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    input.is_automatic ? input.code ?? null : input.code, input.name, input.type, input.value, input.max_discount_paise ?? null, input.min_order_paise,
    input.starts_at ?? null, input.ends_at ?? null, input.is_automatic ? 1 : 0, input.is_active ? 1 : 0, input.stackable ? 1 : 0,
    input.usage_limit ?? null, input.per_customer_limit ?? null, JSON.stringify(input.eligibility), input.exclude_regulated ? 1 : 0, input.gift_variant_id ?? null, now, now,
  );
  const id = r.meta.last_row_id;
  await batch(ctx.db, [auditStmt(ctx, { action: "discount.create", resourceType: "discount", resourceId: id, after: input })]);
  return first(ctx.db, "SELECT * FROM discount_codes WHERE id = ?", id);
}

export async function updateDiscount(ctx: Ctx, id: number, patch: z.infer<typeof DiscountPatch>) {
  requirePerm(ctx, "discounts:write");
  const before = await first<any>(ctx.db, "SELECT * FROM discount_codes WHERE id = ?", id);
  assert(before, notFound("Discount"));
  validate({ ...before, eligibility: undefined, is_automatic: !!before.is_automatic, ...patch } as any);
  // Only a new or re-enabled gift is checked, so an offer whose product was archived can still be edited or switched off.
  if (patch.gift_variant_id !== before.gift_variant_id || (patch.is_active && !before.is_active)) await checkGift(ctx.db, patch.gift_variant_id === undefined ? (patch.is_active ? before.gift_variant_id : null) : patch.gift_variant_id);
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    sets.push(`${k} = ?`);
    params.push(k === "eligibility" ? JSON.stringify(v) : typeof v === "boolean" ? (v ? 1 : 0) : v);
  }
  if (sets.length) {
    await batch(ctx.db, [
      stmt(ctx.db, `UPDATE discount_codes SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`, ...params, nowIso(), id),
      auditStmt(ctx, { action: "discount.update", resourceType: "discount", resourceId: id, before, after: patch }),
    ]);
  }
  return first(ctx.db, "SELECT * FROM discount_codes WHERE id = ?", id);
}

export async function disableDiscount(ctx: Ctx, id: number) {
  return updateDiscount(ctx, id, { is_active: false });
}

// ── Evaluation (server-side, used by quotes and order creation) ──
export interface PricedLine {
  variant_id: number;
  product_id: number;
  category_id: number | null;
  medicine_class: string;
  line_subtotal_paise: number;
}

export interface AppliedDiscount {
  discount_id: number;
  code: string | null;
  name: string;
  amount_paise: number;
  allocations: Map<number, number>; // variant_id → paise
}

/** Allocate an amount across lines proportionally (largest remainder → sums exactly). */
export function allocate(amount: number, lines: { key: number; weight: number }[]): Map<number, number> {
  const total = lines.reduce((s, l) => s + l.weight, 0);
  const out = new Map<number, number>();
  if (total <= 0 || amount <= 0) return out;
  const raw = lines.map((l) => ({ key: l.key, exact: (amount * l.weight) / total }));
  let assigned = 0;
  for (const r of raw) {
    const f = Math.floor(r.exact);
    out.set(r.key, f);
    assigned += f;
  }
  const rest = raw.sort((a, b) => (b.exact % 1) - (a.exact % 1));
  for (let i = 0; assigned < amount && i < rest.length; i++, assigned++) out.set(rest[i].key, (out.get(rest[i].key) ?? 0) + 1);
  return out;
}

export function discountAmount(d: { type: string; value: number; max_discount_paise: number | null }, eligibleSubtotal: number) {
  if (eligibleSubtotal <= 0) return 0;
  let amt = d.type === "percent" ? Math.floor((eligibleSubtotal * d.value) / 10000) : d.value;
  if (d.max_discount_paise) amt = Math.min(amt, d.max_discount_paise);
  return Math.min(amt, eligibleSubtotal);
}

async function evaluateOne(db: Db, d: any, lines: PricedLine[], subtotal: number, customerId: number | null, now: string): Promise<{ ok: true; applied: AppliedDiscount } | { ok: false; reason: string }> {
  if (!d.is_active) return { ok: false, reason: "This coupon is not active" };
  if (d.starts_at && now < d.starts_at) return { ok: false, reason: "This coupon is not active yet" };
  if (d.ends_at && now >= d.ends_at) return { ok: false, reason: "This coupon has expired" };
  if (d.usage_limit != null && d.used_count >= d.usage_limit) return { ok: false, reason: "This coupon has reached its usage limit" };
  if (subtotal < d.min_order_paise) return { ok: false, reason: `Minimum order ₹${(d.min_order_paise / 100).toFixed(0)} for this coupon` };
  const el = parseJson<{ product_ids?: number[]; category_ids?: number[]; group_ids?: number[] }>(d.eligibility, {});
  if (el.group_ids?.length) {
    if (!customerId) return { ok: false, reason: "This coupon is for selected customers only" };
    const m = await first(db, `SELECT 1 FROM customers WHERE id = ? AND EXISTS (SELECT 1 FROM ${jsonValues(db, "customers.group_ids", "g")} WHERE CAST(g.value AS BIGINT) IN (${el.group_ids.map(() => "?").join(",")}))`, customerId, ...el.group_ids);
    if (!m) return { ok: false, reason: "This coupon is for selected customers only" };
  }
  if (d.per_customer_limit != null && customerId) {
    const used = await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM discount_redemptions WHERE discount_id = ? AND customer_id = ? AND released_at IS NULL", d.id, customerId);
    if ((used?.n ?? 0) >= d.per_customer_limit) return { ok: false, reason: "You have already used this coupon" };
  }
  const eligible = lines.filter(
    (l) =>
      !(d.exclude_regulated && l.medicine_class !== "ordinary") &&
      (!el.product_ids?.length || el.product_ids.includes(l.product_id)) &&
      (!el.category_ids?.length || (l.category_id != null && el.category_ids.includes(l.category_id))),
  );
  const eligibleSubtotal = eligible.reduce((s, l) => s + l.line_subtotal_paise, 0);
  if (eligibleSubtotal <= 0) return { ok: false, reason: "This coupon does not apply to the items in your cart" };
  const amount = discountAmount(d, eligibleSubtotal);
  return {
    ok: true,
    applied: {
      discount_id: d.id,
      code: d.code,
      name: d.name,
      amount_paise: amount,
      allocations: allocate(amount, eligible.map((l) => ({ key: l.variant_id, weight: l.line_subtotal_paise }))),
    },
  };
}

/**
 * Pick discounts for a cart. A coupon (if given) is applied with any stackable automatic
 * discounts when it is itself stackable; otherwise alone. Without a coupon the best option
 * among automatic discounts wins (all stackables together vs. the single best non-stackable).
 */
export async function evaluateDiscounts(db: Db, lines: PricedLine[], couponCode: string | null | undefined, customerId: number | null) {
  const now = nowIso();
  const subtotal = lines.reduce((s, l) => s + l.line_subtotal_paise, 0);
  const rules = await all<any>(db, "SELECT * FROM discount_codes WHERE is_automatic = 1 AND is_active = 1");
  const autos = rules.filter((d) => !d.gift_variant_id);
  const autoResults: AppliedDiscount[] = [];
  const autoStackable: AppliedDiscount[] = [];
  for (const d of autos) {
    const r = await evaluateOne(db, d, lines, subtotal, customerId, now);
    if (r.ok) (d.stackable ? autoStackable : autoResults).push(r.applied);
  }
  let couponError: string | null = null;
  let applied: AppliedDiscount[] = [];
  if (couponCode) {
    const d = await first<any>(db, "SELECT * FROM discount_codes WHERE code = ? AND is_automatic = 0", couponCode.trim().toUpperCase());
    if (!d) couponError = "Invalid coupon code";
    else {
      const r = await evaluateOne(db, d, lines, subtotal, customerId, now);
      if (!r.ok) couponError = r.reason;
      else applied = d.stackable ? [r.applied, ...autoStackable] : [r.applied];
    }
  }
  if (!applied.length) {
    const stackSum = autoStackable.reduce((s, a) => s + a.amount_paise, 0);
    const best = autoResults.sort((a, b) => b.amount_paise - a.amount_paise)[0];
    applied = best && best.amount_paise > stackSum ? [best] : autoStackable;
  }
  // Never discount more than a line is worth.
  const perLine = new Map<number, number>();
  for (const a of applied) for (const [k, v] of a.allocations) perLine.set(k, (perLine.get(k) ?? 0) + v);
  for (const l of lines) {
    const over = (perLine.get(l.variant_id) ?? 0) - l.line_subtotal_paise;
    if (over > 0) {
      perLine.set(l.variant_id, l.line_subtotal_paise);
      const last = applied[applied.length - 1];
      last.allocations.set(l.variant_id, (last.allocations.get(l.variant_id) ?? 0) - over);
      last.amount_paise -= over;
    }
  }
  const total = applied.reduce((s, a) => s + a.amount_paise, 0);
  return { applied, perLine, couponError, total, ...(await chooseGift(db, rules.filter((d) => d.gift_variant_id), lines, subtotal - total, customerId, now)) };
}

export interface Gift {
  discount_id: number;
  name: string;
  variant_id: number;
  product_id: number;
  product_name: string;
  variant_title: string;
  sku: string;
  category_id: number | null;
  medicine_class: string;
  hsn_code: string | null;
  tax_rate_bp: number;
  unit_mrp_paise: number;
  image_url: string | null;
}

/**
 * The free gift for a cart: of the offers it qualifies for (on the total after discounts), the one with the highest
 * minimum order; one gift per order, on top of any discount. A gift that is out of stock is passed over, so it never
 * blocks an order. gift_next is the nearest better offer, for "add Rs X more".
 */
async function chooseGift(db: Db, rules: any[], lines: (PricedLine & { quantity?: number })[], net: number, customerId: number | null, now: string) {
  const none: { gift: Gift | null; gift_next: { product_name: string; remaining_paise: number; min_order_paise: number } | null } = { gift: null, gift_next: null };
  if (!rules.length || !lines.length) return none;
  const variants = await giftVariants(db, [...new Set(rules.map((d) => Number(d.gift_variant_id)))]);
  for (const d of [...rules].sort((a, b) => b.min_order_paise - a.min_order_paise || a.id - b.id)) {
    const v = variants.find((x) => x.variant_id === d.gift_variant_id);
    const inCart = lines.find((l) => l.variant_id === d.gift_variant_id)?.quantity ?? 0;
    if (!v?.allowed || v.available < inCart + 1) continue;
    // Checked as if the minimum were met; the minimum itself decides between "gift" and "gift_next".
    const r = await evaluateOne(db, { ...d, min_order_paise: 0 }, lines, net, customerId, now);
    if (!r.ok) continue;
    if (net < d.min_order_paise) {
      none.gift_next = { product_name: v.name, remaining_paise: d.min_order_paise - net, min_order_paise: d.min_order_paise };
      continue;
    }
    none.gift = {
      discount_id: d.id, name: d.name, variant_id: v.variant_id, product_id: v.product_id, product_name: v.name, variant_title: v.title, sku: v.sku,
      category_id: v.category_id, medicine_class: v.medicine_class, hsn_code: v.hsn_code, tax_rate_bp: v.tax_rate_bp, unit_mrp_paise: v.mrp_paise, image_url: photoUrl(v.primary_image_url),
    };
    break;
  }
  return none;
}
