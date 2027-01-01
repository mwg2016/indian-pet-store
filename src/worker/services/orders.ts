import { z } from "zod";
import type { Env } from "../env";
import { all, assert, auditStmt, batch, type Ctx, canSeePII, first, greatest, LIKE_ESC, likeText, paging, pageResult, parseJson, pick, requirePerm, run, stmt } from "../lib/context";
import { randomCode } from "../lib/crypto";
import { jpath, variantStockStmt } from "../lib/variants";
import { AppError, blocked, conflict, invalid, mapDbError, notFound } from "../lib/errors";
import { maskPhone, normalizePhone } from "../lib/phone";
import { addMinutes, nowIso } from "../lib/time";
import { addressLineProblem } from "../../shared/address";
import { photoUrl } from "../../shared/photos";
import { AddressInput, findOrCreateCustomer, recordConsent } from "./customers";
import { orderLink, orderNotificationStmts } from "./messaging";
import { buildQuote, CartItem, type Quote } from "./pricing";
import { createRazorpayOrder } from "./razorpay";
import { activationStmts } from "./reminders";
import { resolveReminderRules } from "./catalog";
import { getSettings } from "./settings";
import type { Db, DbStatement } from "../lib/db";

// ── State machine ──
export const ORDER_STATUSES = ["pending_payment", "placed", "confirmed", "processing", "out_for_delivery", "delivered", "completed", "cancelled", "return_requested", "returned"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending_payment: ["confirmed", "placed", "cancelled"],
  placed: ["confirmed", "cancelled"],
  confirmed: ["processing", "out_for_delivery", "cancelled"],
  processing: ["out_for_delivery", "cancelled"],
  out_for_delivery: ["delivered", "processing", "cancelled"],
  delivered: ["completed", "return_requested"],
  completed: ["return_requested"],
  return_requested: ["returned", "completed"],
  returned: [],
  cancelled: [],
};

/**
 * Store-pickup orders reuse the same statuses: out_for_delivery means "ready for pickup" and delivered means
 * "collected" (the storefront, admin and WhatsApp texts say so). A customer may collect any time after
 * confirmation — e.g. a walk-in sale handed over at the counter — so pickup orders can jump to delivered.
 */
const PICKUP_TRANSITIONS: Partial<Record<OrderStatus, OrderStatus[]>> = {
  confirmed: ["processing", "out_for_delivery", "delivered", "cancelled"],
  processing: ["out_for_delivery", "delivered", "cancelled"],
};

export function allowedTransitions(from: string, fulfillment?: string | null): OrderStatus[] {
  if (fulfillment === "pickup" && PICKUP_TRANSITIONS[from as OrderStatus]) return PICKUP_TRANSITIONS[from as OrderStatus]!;
  return TRANSITIONS[from as OrderStatus] ?? [];
}

export function canTransition(from: string, to: string, fulfillment?: string | null) {
  return allowedTransitions(from, fulfillment).includes(to as OrderStatus);
}

// ── Inputs ──
export const ConsentChoice = z.object({
  order_updates: z.boolean().default(false),
  reminders: z.boolean().default(false),
  marketing: z.boolean().default(false),
});

export const CheckoutInput = z.object({
  items: z.array(CartItem).min(1).max(50),
  customer: z.object({
    name: z.string().trim().min(2).max(100),
    phone: z.string().min(8).max(20),
    email: z.string().trim().email().max(200).optional().nullable().or(z.literal("")),
  }),
  fulfillment: z.enum(["delivery", "pickup"]).default("delivery"),
  address: AddressInput.omit({ name: true }).extend({ name: z.string().trim().max(100).optional() }).optional(),
  payment_method: z.enum(["cod", "razorpay"]),
  coupon_code: z.string().max(30).optional().nullable(),
  consents: ConsentChoice.default({ order_updates: false, reminders: false, marketing: false }),
  customer_note: z.string().max(500).optional().nullable(),
  idempotency_key: z.string().min(8).max(80),
  expected_total_paise: z.number().int().optional().describe("Total the customer saw; order is refused if it changed"),
  turnstile_token: z.string().max(4096).optional(),
});

export const StaffOrderInput = z.object({
  customer_id: z.number().int().optional(),
  customer: z.object({ name: z.string().trim().min(1).max(100), phone: z.string().min(8).max(20), email: z.string().email().optional().nullable() }).optional(),
  items: z.array(CartItem).min(1).max(50),
  fulfillment: z.enum(["delivery", "pickup"]).default("pickup"),
  address: AddressInput.optional(),
  payment_method: z.enum(["cod", "cash", "upi_manual", "card_manual", "razorpay"]).default("cod"),
  mark_paid: z.boolean().default(false).describe("Walk-in: payment already collected in full (cash/UPI/card)"),
  coupon_code: z.string().max(30).optional().nullable(),
  customer_note: z.string().max(500).optional().nullable(),
  source: z.enum(["phone", "walkin", "admin"]).default("admin"),
  order_updates_consent_evidence: z.string().min(10).max(300).optional().describe("Admin UI only: how the customer agreed to WhatsApp order updates (e.g. 'agreed on phone call')"),
  idempotency_key: z.string().min(8).max(80).optional(),
});

export const OrderListInput = z.object({
  q: z.string().max(100).optional().describe("Order number, customer name or phone"),
  status: z.enum(ORDER_STATUSES).optional(),
  statuses: z.array(z.enum(ORDER_STATUSES)).optional(),
  payment_status: z.string().max(30).optional(),
  payment_method: z.string().max(30).optional(),
  source: z.string().max(20).optional(),
  customer_id: z.number().int().optional(),
  from: z.string().optional().describe("ISO date/time (inclusive)"),
  to: z.string().optional(),
  cod_outstanding: z.boolean().optional(),
  rx_pending: z.boolean().optional(),
  page: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export const TransitionInput = z.object({
  order_id: z.number().int().optional(),
  order_number: z.string().optional(),
  to_status: z.enum(ORDER_STATUSES),
  note: z.string().max(500).optional(),
  restock: z.boolean().optional().describe("On cancel after confirmation / on return: put items back into sellable stock (default true for cancel, false for return)"),
  expected_version: z.number().int().optional().describe("Optimistic lock from get_order; refused if the order changed since"),
});

// ── Helpers ──
export function customerStatsStmt(db: Db, customerId: number) {
  return stmt(
    db,
    `UPDATE customers SET
       order_count = (SELECT COUNT(*) FROM orders WHERE customer_id = ?1 AND status NOT IN ('cancelled','pending_payment')),
       total_spent_paise = (SELECT COALESCE(SUM(total_paise - amount_refunded_paise),0) FROM orders WHERE customer_id = ?1 AND status IN ('delivered','completed','return_requested','returned')),
       first_order_at = (SELECT MIN(placed_at) FROM orders WHERE customer_id = ?1 AND status != 'cancelled'),
       last_order_at = (SELECT MAX(placed_at) FROM orders WHERE customer_id = ?1 AND status != 'cancelled'),
       updated_at = ?2
     WHERE id = ?1`,
    customerId, nowIso(),
  );
}

async function newOrderNumber(db: Db) {
  const s = await getSettings(db);
  const d = new Date(Date.now() + 5.5 * 3600_000);
  const ym = `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  return `${s.checkout.order_number_prefix}${ym}-${randomCode(5)}`;
}

async function loadOrder(db: Db, ref: { order_id?: number; order_number?: string }) {
  const o = ref.order_id
    ? await first<any>(db, "SELECT * FROM orders WHERE id = ?", ref.order_id)
    : ref.order_number
      ? await first<any>(db, "SELECT * FROM orders WHERE order_number = ?", ref.order_number)
      : null;
  assert(o, notFound("Order"));
  return o;
}

// ── Create ──
interface CreateArgs {
  customerId: number;
  customerName: string;
  customerPhone: string;
  customerEmail: string | null;
  quote: Quote;
  fulfillment: "delivery" | "pickup";
  address: (z.infer<typeof AddressInput>) | null;
  paymentMethod: string;
  source: string;
  customerNote: string | null;
  idempotencyKey: string | null;
  consentStmts: DbStatement[];
  saveAddress: boolean;
  markPaid?: { method: string };
}

/** Creates the order. If its free gift was given away in the meantime (stock or usage limit), creates it without the gift. */
async function persistOrder(ctx: Ctx, a: CreateArgs) {
  try {
    return await insertOrder(ctx, a);
  } catch (e) {
    const code = (mapDbError(e) as AppError).code;
    if (!a.quote.gift || (code !== "OUT_OF_STOCK" && code !== "CONFLICT")) throw e;
    return insertOrder(ctx, { ...a, quote: { ...a.quote, gift: null } });
  }
}

async function insertOrder(ctx: Ctx, a: CreateArgs) {
  const s = await getSettings(ctx.db);
  const q = a.quote;
  const now = nowIso();
  const orderNumber = await newOrderNumber(ctx.db);
  const online = a.paymentMethod === "razorpay";
  const status: OrderStatus = online ? "pending_payment" : "placed";
  const rules = await resolveReminderRules(ctx.db, q.lines.map((l) => l.variant_id));
  const oid = "(SELECT id FROM orders WHERE order_number = ?)";
  const stmts: DbStatement[] = [
    stmt(
      ctx.db,
      `INSERT INTO orders (order_number, customer_id, source, status, payment_method, payment_status, fulfillment_type, stock_state, version,
         subtotal_paise, discount_paise, tax_paise, delivery_fee_paise, total_paise, amount_paid_paise, customer_name, customer_phone, customer_email,
         shipping_address, pincode, delivery_zone_id, estimated_window, customer_note, requires_rx_review, rx_review_status, has_regulated_items,
         reminder_opt_in, payment_expires_at, idempotency_key, created_by, placed_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?, 'reserved', 1, ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      orderNumber, a.customerId, a.source, status, a.paymentMethod, a.markPaid ? "paid" : online ? "pending" : "unpaid", a.fulfillment,
      q.subtotal_paise, q.discount_paise, q.tax_paise, q.delivery_fee_paise, q.total_paise, a.markPaid ? q.total_paise : 0,
      a.customerName, a.customerPhone, a.customerEmail, a.address ? JSON.stringify(a.address) : null, a.address?.pincode ?? null,
      q.delivery.zone_id, q.delivery.estimated_window, a.customerNote, q.requires_rx_review ? 1 : 0, q.requires_rx_review ? "pending" : "not_required",
      q.has_regulated_items ? 1 : 0, 0, online ? addMinutes(now, s.checkout.payment_hold_minutes) : null, a.idempotencyKey, ctx.actor.label, now, now, now,
    ),
  ];
  for (const l of q.lines) {
    const rule = rules.get(l.variant_id);
    stmts.push(
      stmt(
        ctx.db,
        `INSERT INTO order_items (order_id, product_id, variant_id, sku, product_name, variant_title, category_id, medicine_class, hsn_code, tax_rate_bp, quantity,
           unit_mrp_paise, unit_price_paise, line_subtotal_paise, line_discount_paise, line_tax_paise, line_total_paise,
           reminder_eligible, reminder_duration_days, reminder_lead_days, reminder_repeat_allowed, reminder_template)
         VALUES (${oid},?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        orderNumber, l.product_id, l.variant_id, l.sku, l.product_name, l.variant_title, l.category_id, l.medicine_class, l.hsn_code, l.tax_rate_bp, l.quantity,
        l.unit_mrp_paise, l.unit_price_paise, l.line_subtotal_paise, l.line_discount_paise, l.line_tax_paise, l.line_total_paise,
        rule?.is_enabled ? 1 : 0, rule?.duration_days ?? null, rule?.lead_days ?? null, rule?.repeat_allowed ? 1 : 0, rule?.template_name ?? null,
      ),
      // Reserve: the products trigger (stock_reserved <= stock_on_hand) aborts the whole batch on oversell.
      variantStockStmt(ctx.db, l.variant_id, 0, l.quantity, now),
      stmt(ctx.db, `INSERT INTO inventory_movements (variant_id, delta_reserved, reason, order_id, actor, created_at) VALUES (?, ?, 'reserve', ${oid}, ?, ?)`, l.variant_id, l.quantity, orderNumber, ctx.actor.label, now),
    );
  }
  if (q.gift) {
    const g = q.gift;
    stmts.push(
      stmt(
        ctx.db,
        `INSERT INTO order_items (order_id, product_id, variant_id, sku, product_name, variant_title, category_id, medicine_class, hsn_code, tax_rate_bp, quantity,
           unit_mrp_paise, unit_price_paise, line_subtotal_paise, line_total_paise, is_gift)
         VALUES (${oid},?,?,?,?,?,?,?,?,?,1,?,0,0,0,1)`,
        orderNumber, g.product_id, g.variant_id, g.sku, g.product_name, g.variant_title, g.category_id, g.medicine_class, g.hsn_code, g.tax_rate_bp, g.unit_mrp_paise,
      ),
      variantStockStmt(ctx.db, g.variant_id, 0, 1, now),
      stmt(ctx.db, `INSERT INTO inventory_movements (variant_id, delta_reserved, reason, order_id, actor, created_at) VALUES (?, 1, 'reserve', ${oid}, ?, ?)`, g.variant_id, orderNumber, ctx.actor.label, now),
    );
  }
  // A gift counts as one use of its offer, worth Rs 0 off.
  for (const d of [...q.applied, ...(q.gift ? [{ discount_id: q.gift.discount_id, code: null, amount_paise: 0 }] : [])]) {
    stmts.push(
      // used_count CHECK enforces the global usage cap atomically.
      stmt(ctx.db, "UPDATE discount_codes SET used_count = used_count + 1 WHERE id = ?", d.discount_id),
      stmt(ctx.db, `INSERT INTO discount_redemptions (discount_id, order_id, customer_id, code, amount_paise, created_at) VALUES (?, ${oid}, ?, ?, ?, ?)`, d.discount_id, orderNumber, a.customerId, d.code, d.amount_paise, now),
    );
  }
  stmts.push(
    stmt(ctx.db, `INSERT INTO order_events (order_id, seq, from_status, to_status, actor_type, actor_label, note, created_at) VALUES (${oid}, 1, NULL, ?, ?, ?, ?, ?)`,
      orderNumber, status, ctx.actor.type, ctx.actor.label, `Order created (${a.source})`, now),
  );
  if (a.markPaid) {
    stmts.push(stmt(ctx.db, `INSERT INTO payments (order_id, provider, amount_paise, status, method, collected_by, collected_at, created_at, updated_at) VALUES (${oid}, ?, ?, 'collected', ?, ?, ?, ?, ?)`,
      orderNumber, a.markPaid.method, q.total_paise, a.markPaid.method, ctx.actor.label, now, now, now));
  }
  if (a.saveAddress && a.address) {
    stmts.push(
      // Saved to customers.addresses unless the same line1 + PIN is already there; the first one is the default.
      stmt(ctx.db, pick(ctx.db,
        `UPDATE customers SET addresses = json_insert(addresses, '$[#]', json_set(json(?),
                      '$.id', (SELECT COALESCE(MAX(json_extract(value, '$.id')), 0) + 1 FROM json_each(customers.addresses)),
                      '$.is_default', CASE WHEN json_array_length(addresses) = 0 THEN 1 ELSE 0 END))
                    WHERE id = ? AND NOT EXISTS (SELECT 1 FROM json_each(customers.addresses) AS e
                                                 WHERE json_extract(e.value, '$.line1') = ? AND json_extract(e.value, '$.pincode') = ?)`,
        `UPDATE customers SET addresses = addresses || jsonb_build_array(CAST(? AS JSONB) || jsonb_build_object(
                      'id', jsonb_next_id(addresses, 0), 'is_default', CASE WHEN jsonb_array_length(addresses) = 0 THEN 1 ELSE 0 END))
                    WHERE id = ? AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(customers.addresses) AS e(value)
                                                 WHERE e.value->>'line1' = ? AND e.value->>'pincode' = ?)`),
        JSON.stringify({ label: null, name: a.address.name, phone_e164: a.customerPhone, line1: a.address.line1, line2: a.address.line2 ?? null, landmark: a.address.landmark ?? null,
          city: a.address.city, state: a.address.state, pincode: a.address.pincode, created_at: now }),
        a.customerId, a.address.line1, a.address.pincode),
      stmt(ctx.db, "UPDATE customers SET city = ?, pincode = ? WHERE id = ?", a.address.city, a.address.pincode, a.customerId),
    );
  }
  stmts.push(...a.consentStmts);
  stmts.push(stmt(ctx.db, `UPDATE orders SET reminder_opt_in = COALESCE((SELECT ${jpath(ctx.db, "consents", "reminders.granted", "int")} FROM customers WHERE id = ?), 0) WHERE order_number = ?`, a.customerId, orderNumber));
  stmts.push(customerStatsStmt(ctx.db, a.customerId));
  stmts.push(auditStmt(ctx, { action: "order.create", resourceType: "order", resourceId: orderNumber, after: { total_paise: q.total_paise, items: q.lines.length, payment_method: a.paymentMethod, source: a.source } }));
  await batch(ctx.db, stmts);

  const order = await loadOrder(ctx.db, { order_number: orderNumber });
  // COD/manual orders are "placed" now → confirmation message. Online orders notify once paid.
  if (status === "placed") {
    const notify = await orderNotificationStmts(ctx.env, order, "placed");
    if (notify.length) await batch(ctx.db, notify);
  }
  return order;
}

/** Storefront guest checkout (no email/password). */
export async function checkout(ctx: Ctx, input: z.infer<typeof CheckoutInput>) {
  const phone = normalizePhone(input.customer.phone);
  if (!phone) throw invalid("Enter a valid 10-digit Indian mobile number");
  if (input.fulfillment === "delivery" && !input.address) throw invalid("Delivery address is required");
  if (input.fulfillment === "delivery" && input.address) {
    const problem = addressLineProblem(input.address.line1, input.address.pincode);
    if (problem) throw invalid(`Check the delivery address. ${problem}`);
  }

  // Idempotent retry of the same submission returns the same order.
  const prior = await first<any>(ctx.db, "SELECT * FROM orders WHERE idempotency_key = ?", input.idempotency_key);
  if (prior) {
    if (prior.customer_phone !== phone) throw conflict("Duplicate request key");
    return { order: prior, duplicate: true };
  }
  const settings = await getSettings(ctx.db);
  const existing = await first<{ id: number }>(ctx.db, "SELECT id FROM customers WHERE phone_e164 = ?", phone);
  const quote = await buildQuote(ctx.db, { items: input.items, pincode: input.address?.pincode ?? null, fulfillment: input.fulfillment, coupon_code: input.coupon_code || null }, {
    customerId: existing?.id ?? null,
    channel: "web",
    razorpayConfigured: !!ctx.env.RAZORPAY_KEY_ID,
  });
  if (!quote.valid) throw new AppError("VALIDATION_ERROR", quote.coupon_error ?? quote.errors[0] ?? "Your cart could not be validated", { errors: quote.errors, coupon_error: quote.coupon_error, quote });
  if (input.expected_total_paise !== undefined && input.expected_total_paise !== quote.total_paise) {
    throw new AppError("CONFLICT", "Prices or fees changed since you reviewed your cart. Please review the new total.", { quote });
  }
  if (input.payment_method === "cod" && !quote.payment_options.cod) throw invalid("Cash on delivery is not available for this order");
  if (input.payment_method === "razorpay" && !quote.payment_options.razorpay) throw invalid("Online payment is not available right now");
  if (quote.requires_rx_review && input.payment_method === "razorpay" && settings.compliance.rx_review_gate === "payment") {
    throw invalid("Orders with prescription items are reviewed before payment. Choose cash on delivery or we will send a payment link after review.");
  }

  const { id: customerId } = await findOrCreateCustomer(ctx.db, { phone, name: input.customer.name, email: input.customer.email || null, city: input.address?.city, pincode: input.address?.pincode, source: "web" });
  // Record only affirmative choices made on this form (unticked boxes are not treated as revocation).
  const consentStmts = await recordConsent(
    { ...ctx, actor: { type: "customer", id: String(customerId), label: `customer:${customerId}` } },
    customerId,
    { order_updates: input.consents.order_updates || undefined, reminders: input.consents.reminders || undefined, marketing: input.consents.marketing || undefined },
    "checkout",
    "Checkbox ticked on checkout form",
  );
  const order = await persistOrder(
    { ...ctx, actor: { type: "customer", id: String(customerId), label: `customer:${customerId}` } },
    {
      customerId,
      customerName: input.customer.name,
      customerPhone: phone,
      customerEmail: input.customer.email || null,
      quote,
      fulfillment: input.fulfillment,
      address: input.address ? { ...input.address, name: input.address.name || input.customer.name } : null,
      paymentMethod: input.payment_method,
      source: "web",
      customerNote: input.customer_note ?? null,
      idempotencyKey: input.idempotency_key,
      consentStmts,
      saveAddress: true,
    },
  );
  return { order, duplicate: false };
}

/** Telephone / walk-in / MCP orders — same backend and validation as the storefront. */
export async function createStaffOrder(ctx: Ctx, input: z.infer<typeof StaffOrderInput>) {
  requirePerm(ctx, "orders:write");
  if (input.idempotency_key) {
    const prior = await first<any>(ctx.db, "SELECT * FROM orders WHERE idempotency_key = ?", input.idempotency_key);
    if (prior) return { order: prior, duplicate: true };
  }
  let customer: { id: number; name: string; phone_e164: string; email: string | null } | null = null;
  if (input.customer_id) customer = await first(ctx.db, "SELECT id, name, phone_e164, email FROM customers WHERE id = ? AND status = 'active'", input.customer_id);
  else if (input.customer) {
    const { id } = await findOrCreateCustomer(ctx.db, { ...input.customer, city: input.address?.city, pincode: input.address?.pincode, source: ctx.source === "mcp" ? "mcp" : "admin" });
    customer = await first(ctx.db, "SELECT id, name, phone_e164, email FROM customers WHERE id = ?", id);
  }
  assert(customer, invalid("Give customer_id or customer {name, phone}"));
  if (input.fulfillment === "delivery" && !input.address) throw invalid("Delivery address is required for delivery orders");
  if (input.mark_paid && (input.payment_method === "razorpay" || input.payment_method === "cod")) throw invalid("mark_paid is for cash/UPI/card collected at the counter");
  const quote = await buildQuote(ctx.db, { items: input.items, pincode: input.address?.pincode ?? null, fulfillment: input.fulfillment, coupon_code: input.coupon_code || null }, {
    customerId: customer.id,
    channel: "staff",
    razorpayConfigured: !!ctx.env.RAZORPAY_KEY_ID,
  });
  if (!quote.valid) throw new AppError("VALIDATION_ERROR", quote.coupon_error ?? quote.errors[0] ?? "Order could not be validated", { errors: quote.errors, coupon_error: quote.coupon_error });
  if (input.payment_method === "razorpay" && !quote.payment_options.razorpay) throw invalid("Online payment is not configured");
  if (input.payment_method === "cod" && input.fulfillment === "delivery" && !quote.payment_options.cod) throw invalid("COD is not available for this delivery zone");
  let consentStmts: DbStatement[] = [];
  if (input.order_updates_consent_evidence) {
    if (ctx.source === "mcp") throw invalid("Consent cannot be recorded by an AI client");
    consentStmts = await recordConsent(ctx, customer.id, { order_updates: true }, "admin", input.order_updates_consent_evidence);
  }
  const order = await persistOrder(ctx, {
    customerId: customer.id,
    customerName: customer.name,
    customerPhone: customer.phone_e164,
    customerEmail: customer.email,
    quote,
    fulfillment: input.fulfillment,
    address: input.address ?? null,
    paymentMethod: input.payment_method,
    source: ctx.source === "mcp" ? "mcp" : input.source,
    customerNote: input.customer_note ?? null,
    idempotencyKey: input.idempotency_key ?? null,
    consentStmts,
    saveAddress: !!input.address,
    markPaid: input.mark_paid ? { method: input.payment_method } : undefined,
  });
  return { order: await getOrder(ctx, { order_id: order.id }), duplicate: false };
}

// ── Razorpay order (payment hold) ──
export async function initOnlinePayment(env: Env, orderNumber: string) {
  const o = await loadOrder(env.DB, { order_number: orderNumber });
  if (o.payment_method !== "razorpay") throw invalid("This order is not an online-payment order");
  if (o.status !== "pending_payment") throw invalid(o.payment_status === "paid" ? "This order is already paid" : `Order is ${o.status}`);
  if (o.payment_expires_at && o.payment_expires_at < nowIso()) throw invalid("The payment window for this order has expired");
  let rzpOrderId = o.razorpay_order_id as string | null;
  if (!rzpOrderId) {
    const r = await createRazorpayOrder(env, o.total_paise, o.order_number, { order_number: o.order_number });
    if (r.amount !== o.total_paise || r.currency !== "INR") throw new AppError("PAYMENT_ERROR", "Payment amount mismatch");
    const upd = await run(env.DB, "UPDATE orders SET razorpay_order_id = ?, updated_at = ? WHERE id = ? AND razorpay_order_id IS NULL", r.id, nowIso(), o.id);
    if (upd.meta.changes) {
      await run(env.DB, "INSERT INTO payments (order_id, provider, provider_order_id, amount_paise, status, created_at, updated_at) VALUES (?, 'razorpay', ?, ?, 'created', ?, ?)", o.id, r.id, o.total_paise, nowIso(), nowIso());
      rzpOrderId = r.id;
    } else {
      rzpOrderId = (await loadOrder(env.DB, { order_id: o.id })).razorpay_order_id;
    }
  }
  const s = await getSettings(env.DB);
  return {
    key: env.RAZORPAY_KEY_ID,
    amount: o.total_paise,
    currency: "INR",
    order_id: rzpOrderId,
    name: s.store.name,
    description: `Order ${o.order_number}`,
    prefill: { name: o.customer_name, contact: o.customer_phone, email: o.customer_email ?? undefined },
    notes: { order_number: o.order_number },
    expires_at: o.payment_expires_at,
  };
}

// ── Read ──
export function presentOrder(ctx: Ctx | null, o: any) {
  const pii = ctx ? canSeePII(ctx) : true;
  const address = parseJson<any>(o.shipping_address, null);
  return {
    ...o,
    customer_phone: pii ? o.customer_phone : maskPhone(o.customer_phone),
    customer_email: pii ? o.customer_email : o.customer_email ? "•••" : null,
    shipping_address: address ? (pii ? address : { city: address.city, state: address.state, pincode: address.pincode, masked: true }) : null,
    cod_outstanding_paise: ["cod", "cash", "upi_manual", "card_manual"].includes(o.payment_method) && !["cancelled", "returned"].includes(o.status) ? Math.max(0, o.total_paise - o.amount_paid_paise) : 0,
    refund_due_paise: ["cancelled", "returned"].includes(o.status) ? Math.max(0, o.amount_paid_paise - o.amount_refunded_paise) : 0,
    allowed_transitions: allowedTransitions(o.status, o.fulfillment_type),
  };
}

export async function listOrders(ctx: Ctx, input: z.infer<typeof OrderListInput>) {
  requirePerm(ctx, "orders:read");
  const p = paging(input);
  const w: string[] = [];
  const params: unknown[] = [];
  if (input.status) { w.push("o.status = ?"); params.push(input.status); }
  if (input.statuses?.length) { w.push(`o.status IN (${input.statuses.map(() => "?").join(",")})`); params.push(...input.statuses); }
  if (input.payment_status) { w.push("o.payment_status = ?"); params.push(input.payment_status); }
  if (input.payment_method) { w.push("o.payment_method = ?"); params.push(input.payment_method); }
  if (input.source) { w.push("o.source = ?"); params.push(input.source); }
  if (input.customer_id) { w.push("o.customer_id = ?"); params.push(input.customer_id); }
  if (input.from) { w.push("o.placed_at >= ?"); params.push(input.from); }
  if (input.to) { w.push("o.placed_at < ?"); params.push(input.to); }
  if (input.rx_pending) w.push("o.rx_review_status = 'pending'");
  if (input.cod_outstanding) w.push("o.payment_method IN ('cod','cash','upi_manual','card_manual') AND o.amount_paid_paise < o.total_paise AND o.status NOT IN ('cancelled','returned')");
  if (input.q) {
    const phone = normalizePhone(input.q);
    if (phone) { w.push("o.customer_phone = ?"); params.push(phone); }
    else { w.push(`(o.order_number LIKE ? ${LIKE_ESC} OR o.customer_name LIKE ? ${LIKE_ESC})`); params.push(`%${likeText(input.q.toUpperCase())}%`, `%${likeText(input.q)}%`); }
  }
  const rows = await all<any>(
    ctx.db,
    `SELECT o.id, o.order_number, o.customer_id, o.customer_name, o.customer_phone, o.source, o.status, o.payment_method, o.payment_status, o.fulfillment_type,
            o.total_paise, o.amount_paid_paise, o.amount_refunded_paise, o.pincode, o.rx_review_status, o.has_regulated_items, o.placed_at, o.updated_at,
            (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id) AS item_count
     FROM orders o ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY o.id DESC LIMIT ? OFFSET ?`,
    ...params, p.limit + 1, p.offset,
  );
  const res = pageResult(rows, p);
  return { ...res, items: res.items.map((o) => presentOrder(ctx, o)) };
}

// Notes share the order_events timeline with status changes (kind = 'note', no seq); actor_label is the author.
const ORDER_NOTES_SQL = "SELECT id, actor_label AS author, note, created_at FROM order_events WHERE order_id = ? AND kind = 'note' ORDER BY id";

export function orderNoteStmt(db: Db, orderId: number, actorType: string, author: string, note: string, at: string) {
  return stmt(db, "INSERT INTO order_events (order_id, kind, actor_type, actor_label, note, created_at) VALUES (?, 'note', ?, ?, ?, ?)", orderId, actorType, author, note, at);
}

export async function getOrder(ctx: Ctx, ref: { order_id?: number; order_number?: string }) {
  requirePerm(ctx, "orders:read");
  const o = await loadOrder(ctx.db, ref);
  const [items, history, notes, payments, refunds, prescriptions, discounts] = await Promise.all([
    all<any>(ctx.db, "SELECT i.*, p.primary_image_url AS image_url FROM order_items i LEFT JOIN products p ON p.id = i.product_id WHERE i.order_id = ? ORDER BY i.id", o.id),
    all(ctx.db, "SELECT seq, from_status, to_status, actor_type, actor_label, note, created_at FROM order_events WHERE order_id = ? AND kind = 'status' ORDER BY seq", o.id),
    all(ctx.db, ORDER_NOTES_SQL, o.id),
    all(ctx.db, "SELECT id, provider, provider_order_id, provider_payment_id, amount_paise, status, method, collected_by, collected_at, error_description, created_at FROM payments WHERE order_id = ? ORDER BY id", o.id),
    all(ctx.db, "SELECT id, amount_paise, reason, method, status, provider_refund_id, requested_by, created_at FROM refunds WHERE order_id = ? ORDER BY id", o.id),
    all(ctx.db, "SELECT id, content_type, size_bytes, uploaded_at, reviewed_by, reviewed_at, review_note FROM prescriptions WHERE order_id = ?", o.id),
    all(ctx.db, "SELECT code, amount_paise, released_at FROM discount_redemptions WHERE order_id = ?", o.id),
  ]);
  return { ...presentOrder(ctx, o), items: items.map((i) => ({ ...i, image_url: photoUrl(i.image_url) })), history, notes, payments, refunds, prescriptions, discounts };
}

// ── Transitions ──
export async function transitionOrder(ctx: Ctx, input: z.infer<typeof TransitionInput>, opts: { system?: boolean } = {}) {
  if (!opts.system) requirePerm(ctx, "orders:write");
  const o = await loadOrder(ctx.db, input);
  const to = input.to_status;
  if (input.expected_version !== undefined && input.expected_version !== o.version) throw conflict("The order changed since you loaded it; reload and try again", { version: o.version });
  if (o.status === to) return { order: presentOrder(ctx, o), unchanged: true };
  if (!canTransition(o.status, to, o.fulfillment_type)) throw new AppError("INVALID_TRANSITION", `Cannot move ${o.fulfillment_type === "pickup" ? "a store-pickup" : "an"} order from ${o.status} to ${to}`, { allowed: allowedTransitions(o.status, o.fulfillment_type) });

  // Guards
  if (o.status === "pending_payment" && (to === "confirmed" || to === "placed") && o.payment_status !== "paid") {
    throw invalid("Online-payment orders are confirmed automatically once payment is verified");
  }
  if (to === "confirmed" || to === "processing" || to === "out_for_delivery") {
    if (o.rx_review_status === "pending") throw blocked("Prescription review is pending. An authorized person must approve the prescription before fulfillment.");
    if (o.rx_review_status === "rejected") throw blocked("Prescription was rejected; this order cannot be fulfilled");
  }

  const now = nowIso();
  const items = await all<any>(ctx.db, "SELECT id, variant_id, product_id, quantity, is_gift FROM order_items WHERE order_id = ?", o.id);
  const stmts: DbStatement[] = [
    // Optimistic lock: a concurrent transition already inserted seq = version + 1 → UNIQUE fails → whole batch aborts.
    stmt(ctx.db, "INSERT INTO order_events (order_id, seq, from_status, to_status, actor_type, actor_label, note, created_at) VALUES (?,?,?,?,?,?,?,?)",
      o.id, o.version + 1, o.status, to, ctx.actor.type, ctx.actor.label, input.note ?? null, now),
  ];

  // Stock effects (exactly once, driven by stock_state).
  let stockState = o.stock_state as string;
  // sold: +1 when units leave for good (commit), -1 when they come back (restock): products.sold_qty, the "popular" sort.
  const move = (deltaOnHand: number, deltaReserved: number, reason: string, sold = 0) => {
    for (const it of items) {
      stmts.push(
        variantStockStmt(ctx.db, it.variant_id, deltaOnHand * it.quantity, deltaReserved * it.quantity, now),
        stmt(ctx.db, "INSERT INTO inventory_movements (variant_id, delta_on_hand, delta_reserved, reason, order_id, actor, created_at) VALUES (?,?,?,?,?,?,?)", it.variant_id, deltaOnHand * it.quantity, deltaReserved * it.quantity, reason, o.id, ctx.actor.label, now),
      );
      // Free gifts do not make a product "popular".
      if (sold && !it.is_gift) stmts.push(stmt(ctx.db, `UPDATE products SET sold_qty = ${greatest(ctx.db)}(sold_qty + ?, 0) WHERE id = ?`, sold * it.quantity, it.product_id));
    }
  };
  if (to === "confirmed" && stockState === "reserved") { move(-1, -1, "commit", 1); stockState = "committed"; }
  if (to === "cancelled") {
    if (stockState === "reserved") { move(0, -1, "release"); stockState = "released"; }
    else if (stockState === "committed" && input.restock !== false) { move(1, 0, "restock", -1); stockState = "restocked"; }
    // Give the coupon use back.
    stmts.push(
      stmt(ctx.db, `UPDATE discount_codes SET used_count = ${greatest(ctx.db)}(used_count - 1, 0) WHERE id IN (SELECT discount_id FROM discount_redemptions WHERE order_id = ? AND released_at IS NULL)`, o.id),
      stmt(ctx.db, "UPDATE discount_redemptions SET released_at = ? WHERE order_id = ? AND released_at IS NULL", now, o.id),
      stmt(ctx.db, "UPDATE outbox_jobs SET status = 'cancelled', last_error = 'order_cancelled', updated_at = ? WHERE related_type = 'order' AND related_id = ? AND status = 'pending'", now, o.id),
    );
  }
  if (to === "returned" && stockState === "committed" && input.restock === true) { move(1, 0, "restock", -1); stockState = "restocked"; }

  const ts = to === "confirmed" ? "confirmed_at" : to === "delivered" ? "delivered_at" : to === "cancelled" ? "cancelled_at" : null;
  stmts.push(
    stmt(ctx.db, `UPDATE orders SET status = ?, stock_state = ?, version = version + 1, updated_at = ?${ts ? `, ${ts} = ?` : ""}${to === "cancelled" ? ", cancel_reason = ?" : ""} WHERE id = ? AND version = ?`,
      ...[to, stockState, now, ...(ts ? [now] : []), ...(to === "cancelled" ? [input.note ?? "cancelled"] : []), o.id, o.version]),
  );
  stmts.push(customerStatsStmt(ctx.db, o.customer_id));
  if (to === "delivered") stmts.push(...(await activationStmts(ctx.env, o.id, now, ctx.actor.label)));
  if (to === "cancelled") stmts.push(stmt(ctx.db, "UPDATE reminders SET status = 'cancelled', status_reason = 'order_cancelled', updated_at = ? WHERE order_id = ? AND status IN ('scheduled','paused')", now, o.id));
  stmts.push(...(await orderNotificationStmts(ctx.env, o, to)));
  stmts.push(auditStmt(ctx, { action: "order.transition", resourceType: "order", resourceId: o.order_number, before: { status: o.status, stock_state: o.stock_state }, after: { status: to, stock_state: stockState, note: input.note } }));
  await batch(ctx.db, stmts);
  const updated = await loadOrder(ctx.db, { order_id: o.id });
  return { order: presentOrder(ctx, updated), unchanged: false };
}

export async function addOrderNote(ctx: Ctx, input: { order_id?: number; order_number?: string; note: string }) {
  requirePerm(ctx, "orders:write");
  const o = await loadOrder(ctx.db, input);
  await batch(ctx.db, [
    orderNoteStmt(ctx.db, o.id, ctx.actor.type, ctx.actor.label, input.note, nowIso()),
    auditStmt(ctx, { action: "order.note", resourceType: "order", resourceId: o.order_number }),
  ]);
  return all(ctx.db, ORDER_NOTES_SQL, o.id);
}

export const DeliveryInfoInput = z.object({
  order_id: z.number().int().optional(),
  order_number: z.string().optional(),
  tracking_number: z.string().max(80).optional().nullable(),
  driver_name: z.string().max(80).optional().nullable(),
  driver_phone: z.string().max(20).optional().nullable(),
  estimated_window: z.string().max(120).optional().nullable(),
});

export async function updateDeliveryInfo(ctx: Ctx, input: z.infer<typeof DeliveryInfoInput>) {
  requirePerm(ctx, "orders:write");
  const o = await loadOrder(ctx.db, input);
  const driverPhone = input.driver_phone ? normalizePhone(input.driver_phone) ?? input.driver_phone : input.driver_phone;
  // Omitted field = keep; null or "" = clear.
  const fields: [string, string | null | undefined][] = [
    ["tracking_number", input.tracking_number],
    ["driver_name", input.driver_name],
    ["driver_phone", driverPhone],
    ["estimated_window", input.estimated_window],
  ];
  const set = fields.filter(([, v]) => v !== undefined);
  if (!set.length) return getOrder(ctx, { order_id: o.id });
  await batch(ctx.db, [
    stmt(ctx.db, `UPDATE orders SET ${set.map(([k]) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`, ...set.map(([, v]) => (v === "" ? null : v ?? null)), nowIso(), o.id),
    auditStmt(ctx, { action: "order.delivery_info", resourceType: "order", resourceId: o.order_number, after: input }),
  ]);
  return getOrder(ctx, { order_id: o.id });
}

export async function reviewPrescription(ctx: Ctx, input: { order_id: number; decision: "approve" | "reject"; note: string }) {
  requirePerm(ctx, "rx:review");
  const o = await loadOrder(ctx.db, input);
  if (o.rx_review_status !== "pending") throw invalid(`Prescription review is ${o.rx_review_status}`);
  if (input.decision === "approve") {
    const rx = await first<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM prescriptions WHERE order_id = ?", o.id);
    if (!rx?.n) throw invalid("No prescription is on file for this order. Ask the customer to upload it from their order link, or upload the copy you received.");
  }
  const status = input.decision === "approve" ? "approved" : "rejected";
  await batch(ctx.db, [
    stmt(ctx.db, "UPDATE orders SET rx_review_status = ?, updated_at = ? WHERE id = ?", status, nowIso(), o.id),
    stmt(ctx.db, "UPDATE prescriptions SET reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE order_id = ? AND reviewed_at IS NULL", ctx.actor.label, nowIso(), input.note, o.id),
    orderNoteStmt(ctx.db, o.id, ctx.actor.type, ctx.actor.label, `Prescription ${status}: ${input.note}`, nowIso()),
    auditStmt(ctx, { action: `order.rx_${input.decision}`, resourceType: "order", resourceId: o.order_number, detail: input.note }),
  ]);
  if (status === "rejected" && ["placed", "pending_payment"].includes(o.status)) {
    await transitionOrder(ctx, { order_id: o.id, to_status: "cancelled", note: `Prescription rejected: ${input.note}` }, { system: true });
  }
  return getOrder(ctx, { order_id: o.id });
}

// ── Cron: release expired unpaid holds (after reconciling with Razorpay) ──
export async function expireUnpaidOrders(ctx: Ctx, limit = 10) {
  const now = nowIso();
  const due = await all<any>(ctx.db, "SELECT id, order_number, razorpay_order_id FROM orders WHERE status = 'pending_payment' AND payment_expires_at < ? ORDER BY payment_expires_at LIMIT ?", now, limit);
  let expired = 0, reconciled = 0;
  const { reconcileRazorpayOrder } = await import("./payments");
  for (const o of due) {
    if (o.razorpay_order_id && ctx.env.RAZORPAY_KEY_ID) {
      try {
        if (await reconcileRazorpayOrder(ctx, o.razorpay_order_id)) { reconciled++; continue; }
      } catch (e) {
        console.error("reconcile failed", o.order_number, (e as Error).message);
        continue; // ambiguous: do not cancel while we cannot confirm payment status
      }
    }
    try {
      await transitionOrder(ctx, { order_id: o.id, to_status: "cancelled", note: "Payment not completed in time; stock released" }, { system: true });
      expired++;
    } catch (e) {
      console.error("expire failed", o.order_number, (e as Error).message);
    }
  }
  return { checked: due.length, expired, reconciled };
}

export async function publicOrderView(env: Env, orderNumber: string) {
  const o = await first<any>(env.DB, "SELECT * FROM orders WHERE order_number = ?", orderNumber);
  if (!o) return null;
  const [items, history, rx] = await Promise.all([
    all<any>(env.DB, `SELECT i.product_name, i.variant_title, i.quantity, i.unit_price_paise, i.line_discount_paise, i.line_total_paise, i.medicine_class, i.is_gift, p.primary_image_url AS image_url
                       FROM order_items i LEFT JOIN products p ON p.id = i.product_id WHERE i.order_id = ? ORDER BY i.id`, o.id),
    all(env.DB, "SELECT to_status, created_at FROM order_events WHERE order_id = ? AND kind = 'status' ORDER BY seq", o.id),
    first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM prescriptions WHERE order_id = ?", o.id),
  ]);
  const addr = parseJson<any>(o.shipping_address, null);
  return {
    order_number: o.order_number,
    status: o.status,
    payment_method: o.payment_method,
    payment_status: o.payment_status,
    fulfillment_type: o.fulfillment_type,
    subtotal_paise: o.subtotal_paise,
    discount_paise: o.discount_paise,
    tax_paise: o.tax_paise,
    delivery_fee_paise: o.delivery_fee_paise,
    total_paise: o.total_paise,
    amount_paid_paise: o.amount_paid_paise,
    customer_name: o.customer_name,
    customer_phone: maskPhone(o.customer_phone),
    shipping_address: addr ? { ...addr } : null,
    estimated_window: o.estimated_window,
    tracking_number: o.tracking_number,
    driver_name: o.status === "out_for_delivery" ? o.driver_name : null,
    rx_review_status: o.rx_review_status,
    prescriptions_uploaded: rx?.n ?? 0,
    placed_at: o.placed_at,
    delivered_at: o.delivered_at,
    payment_expires_at: o.status === "pending_payment" ? o.payment_expires_at : null,
    items: items.map((i) => ({ ...i, image_url: photoUrl(i.image_url) })),
    history,
  };
}

export { orderLink };
