import { z } from "zod";
import { all } from "../lib/context";
import { istDate, nowIso } from "../lib/time";
import { isRegulated } from "./catalog";
import { lookupPincode } from "./delivery";
import { type AppliedDiscount, evaluateDiscounts, type Gift } from "./discounts";
import { getSettings } from "./settings";
import type { Db } from "../lib/db";
import { holdsVariant, variantJoin } from "../lib/variants";
import { photoUrl } from "../../shared/photos";

export const CartItem = z.object({ variant_id: z.number().int().positive(), quantity: z.number().int().min(1).max(100) });

export const QuoteInput = z.object({
  items: z.array(CartItem).min(1).max(50),
  pincode: z.string().regex(/^[1-9]\d{5}$/).optional().nullable(),
  fulfillment: z.enum(["delivery", "pickup"]).default("delivery"),
  coupon_code: z.string().max(30).optional().nullable(),
});

export interface QuoteLine {
  variant_id: number;
  product_id: number;
  product_name: string;
  product_slug: string;
  variant_title: string;
  sku: string;
  category_id: number | null;
  medicine_class: string;
  hsn_code: string | null;
  tax_rate_bp: number;
  quantity: number;
  unit_mrp_paise: number;
  unit_price_paise: number;
  line_subtotal_paise: number;
  line_discount_paise: number;
  line_tax_paise: number;
  line_total_paise: number;
  image_url: string | null;
  available: number;
  error: string | null;
}

export interface Quote {
  lines: QuoteLine[];
  subtotal_paise: number;
  discount_paise: number;
  tax_paise: number;
  delivery_fee_paise: number;
  total_paise: number;
  discounts: { discount_id: number; code: string | null; name: string; amount_paise: number }[];
  applied: AppliedDiscount[];
  /** Free gift added to this order at no charge; not one of `lines` and not in any total. */
  gift: Gift | null;
  gift_next: { product_name: string; remaining_paise: number; min_order_paise: number } | null;
  coupon_error: string | null;
  delivery: {
    fulfillment: "delivery" | "pickup";
    serviceable: boolean | null;
    zone_id: number | null;
    zone_name: string | null;
    estimated_window: string | null;
    delivery_notes: string | null;
    free_delivery_threshold_paise: number | null;
    min_order_paise: number;
  };
  payment_options: { cod: boolean; razorpay: boolean };
  requires_rx_review: boolean;
  has_regulated_items: boolean;
  errors: string[];
  valid: boolean;
}

/** GST included in a tax-inclusive amount: amount × r / (1 + r). */
export function inclusiveTax(amountPaise: number, rateBp: number) {
  if (rateBp <= 0 || amountPaise <= 0) return 0;
  return Math.round((amountPaise * rateBp) / (10000 + rateBp));
}

/**
 * Server-side price/validity calculation. The client's prices are never trusted; order
 * creation recomputes this and refuses if anything is invalid.
 */
export async function buildQuote(
  db: Db,
  input: z.infer<typeof QuoteInput>,
  opts: { customerId?: number | null; channel: "web" | "staff"; razorpayConfigured: boolean },
): Promise<Quote> {
  const settings = await getSettings(db);
  const errors: string[] = [];
  // Merge duplicate variant lines.
  const qty = new Map<number, number>();
  for (const it of input.items) qty.set(it.variant_id, (qty.get(it.variant_id) ?? 0) + it.quantity);
  const ids = [...qty.keys()];
  const rows = await all<any>(
    db,
    `SELECT v.id AS variant_id, v.sku, v.title, v.mrp_paise, v.price_paise, v.is_active, v.expiry_date,
            v.stock_on_hand - v.stock_reserved AS available,
            p.id AS product_id, p.name, p.slug, p.status, p.category_id, p.medicine_class, p.hsn_code, p.tax_rate_bp, p.primary_image_url
     FROM products p ${variantJoin()}
     WHERE ${holdsVariant("p", ids.length)} AND v.id IN (${ids.map(() => "?").join(",")})`,
    ...ids, ...ids,
  );
  const today = istDate(nowIso());
  const lines: QuoteLine[] = [];
  for (const id of ids) {
    const r = rows.find((x) => x.variant_id === id);
    const q = qty.get(id)!;
    if (!r) {
      errors.push(`Item #${id} is no longer available`);
      continue;
    }
    let error: string | null = null;
    if (r.status !== "published" || !r.is_active) error = "No longer available";
    else if (r.medicine_class === "restricted" || r.medicine_class === "unclassified") error = "This product cannot be ordered online";
    else if (isRegulated(r.medicine_class) && !settings.compliance.regulated_sales_approved) error = "This product is not available for online orders yet";
    else if (r.expiry_date && r.expiry_date < today) error = "Out of stock (batch expired)";
    else if (q > settings.checkout.max_qty_per_line) error = `Maximum ${settings.checkout.max_qty_per_line} per order`;
    else if (r.available < q) error = r.available > 0 ? `Only ${r.available} left in stock` : "Out of stock";
    if (error) errors.push(`${r.name} (${r.title}): ${error}`);
    const sub = r.price_paise * q;
    lines.push({
      variant_id: id,
      product_id: r.product_id,
      product_name: r.name,
      product_slug: r.slug,
      variant_title: r.title,
      sku: r.sku,
      category_id: r.category_id,
      medicine_class: r.medicine_class,
      hsn_code: r.hsn_code,
      tax_rate_bp: r.tax_rate_bp,
      quantity: q,
      unit_mrp_paise: r.mrp_paise,
      unit_price_paise: r.price_paise,
      line_subtotal_paise: sub,
      line_discount_paise: 0,
      line_tax_paise: 0,
      line_total_paise: sub,
      image_url: photoUrl(r.primary_image_url),
      available: Math.max(0, r.available),
      error,
    });
  }

  // Totals cover only lines that can actually be bought; errored lines are shown but not charged.
  const subtotal = lines.reduce((s, l) => s + (l.error ? 0 : l.line_subtotal_paise), 0);
  const disc = await evaluateDiscounts(
    db,
    lines.filter((l) => !l.error).map((l) => ({ variant_id: l.variant_id, product_id: l.product_id, category_id: l.category_id, medicine_class: l.medicine_class, line_subtotal_paise: l.line_subtotal_paise, quantity: l.quantity })),
    input.coupon_code,
    opts.customerId ?? null,
  );
  for (const l of lines) {
    l.line_discount_paise = disc.perLine.get(l.variant_id) ?? 0;
    l.line_total_paise = l.line_subtotal_paise - l.line_discount_paise;
    l.line_tax_paise = inclusiveTax(l.line_total_paise, l.tax_rate_bp);
  }
  const discount = disc.total;
  const net = subtotal - discount;

  // Delivery / pickup
  let fee = 0;
  const delivery: Quote["delivery"] = {
    fulfillment: input.fulfillment,
    serviceable: null,
    zone_id: null,
    zone_name: null,
    estimated_window: null,
    delivery_notes: null,
    free_delivery_threshold_paise: null,
    min_order_paise: 0,
  };
  let codAllowed = settings.checkout.cod_enabled;
  if (input.fulfillment === "pickup") {
    if (!settings.checkout.pickup_enabled) errors.push("Store pickup is not available");
    delivery.serviceable = settings.checkout.pickup_enabled;
    delivery.estimated_window = "Ready for pickup after confirmation";
  } else if (input.pincode) {
    const z = await lookupPincode(db, input.pincode);
    delivery.serviceable = z.serviceable;
    if (!z.serviceable || !z.zone) {
      errors.push(`Sorry, we do not deliver to PIN code ${input.pincode} yet`);
    } else {
      delivery.zone_id = z.zone.id;
      delivery.zone_name = z.zone.name;
      delivery.estimated_window = z.zone.estimated_window;
      delivery.delivery_notes = z.zone.delivery_notes;
      delivery.free_delivery_threshold_paise = z.zone.free_delivery_threshold_paise;
      delivery.min_order_paise = z.zone.min_order_paise;
      fee = z.zone.free_delivery_threshold_paise != null && net >= z.zone.free_delivery_threshold_paise ? 0 : z.zone.fee_paise;
      if (net < z.zone.min_order_paise) errors.push(`Minimum order for ${z.zone.name} is ₹${(z.zone.min_order_paise / 100).toFixed(0)}`);
      codAllowed = codAllowed && z.zone.cod_available;
    }
  } else if (opts.channel === "web") {
    errors.push("Enter your delivery PIN code");
  }

  const hasRegulated = lines.some((l) => isRegulated(l.medicine_class));
  const requiresRx = lines.some((l) => l.medicine_class === "prescription");
  const total = net + fee;
  const tax = lines.reduce((s, l) => s + (l.error ? 0 : l.line_tax_paise), 0);
  if (!lines.length) errors.push("Your cart is empty");

  return {
    lines,
    subtotal_paise: subtotal,
    discount_paise: discount,
    tax_paise: tax,
    delivery_fee_paise: fee,
    total_paise: total,
    discounts: disc.applied.map((a) => ({ discount_id: a.discount_id, code: a.code, name: a.name, amount_paise: a.amount_paise })),
    applied: disc.applied,
    gift: disc.gift,
    gift_next: disc.gift_next,
    coupon_error: disc.couponError,
    delivery,
    payment_options: { cod: codAllowed, razorpay: settings.checkout.razorpay_enabled && opts.razorpayConfigured },
    requires_rx_review: requiresRx,
    has_regulated_items: hasRegulated,
    errors,
    valid: errors.length === 0 && !disc.couponError,
  };
}

export function publicQuote(q: Quote) {
  const { applied: _applied, ...rest } = q;
  return { ...rest, lines: rest.lines.map(({ available: _a, ...l }) => l) };
}
