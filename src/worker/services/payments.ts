import { z } from "zod";
import type { Env } from "../env";
import { all, assert, audit, auditStmt, batch, type Ctx, first, paging, pageResult, requirePerm, run, stmt, systemCtx } from "../lib/context";
import { AppError, invalid, notFound } from "../lib/errors";
import { nowIso } from "../lib/time";
import { claimApproval, createApproval, finishApproval } from "./approvals";
import { orderNotificationStmts } from "./messaging";
import { customerStatsStmt, orderNoteStmt, transitionOrder } from "./orders";
import { createRefund, fetchOrderPayments, fetchPayment, type RzpPayment, verifyCheckoutSignature } from "./razorpay";
import { getSettings } from "./settings";

/**
 * Apply a captured Razorpay payment to its order. Idempotent: duplicate webhooks / client
 * callbacks are no-ops (payments.provider_payment_id is UNIQUE; order status is versioned).
 * Amount, currency, order id and captured state are all verified against our own records.
 */
export async function applyCapturedPayment(env: Env, rzp: RzpPayment, source: "checkout" | "webhook" | "reconcile") {
  const db = env.DB;
  const ctx = { ...systemCtx(env, source === "webhook" ? "webhook" : "cron"), actor: { type: "system" as const, id: null, label: `razorpay:${source}` } };
  const o = await first<any>(db, "SELECT * FROM orders WHERE razorpay_order_id = ?", rzp.order_id);
  if (!o) return { ok: false, reason: "unknown_order" };
  const now = nowIso();
  if (rzp.status !== "captured") {
    if (rzp.status === "failed") {
      await run(db, `INSERT INTO payments (order_id, provider, provider_order_id, provider_payment_id, amount_paise, currency, status, method, error_code, error_description, created_at, updated_at)
                     VALUES (?, 'razorpay', ?, ?, ?, ?, 'failed', ?, ?, ?, ?, ?) ON CONFLICT(provider_payment_id) DO UPDATE SET status = 'failed', updated_at = excluded.updated_at`,
        o.id, rzp.order_id, rzp.id, rzp.amount, rzp.currency, rzp.method, rzp.error_code ?? null, rzp.error_description ?? null, now, now);
      return { ok: false, reason: "payment_failed" };
    }
    return { ok: false, reason: `payment_${rzp.status}` };
  }
  if (rzp.amount !== o.total_paise || rzp.currency !== "INR") {
    await audit(ctx, { action: "payment.mismatch", resourceType: "order", resourceId: o.order_number, outcome: "error", detail: `expected ${o.total_paise} INR, got ${rzp.amount} ${rzp.currency}` });
    return { ok: false, reason: "amount_mismatch" };
  }
  const ins = await run(
    db,
    `INSERT INTO payments (order_id, provider, provider_order_id, provider_payment_id, amount_paise, currency, status, method, created_at, updated_at)
     VALUES (?, 'razorpay', ?, ?, ?, 'INR', 'captured', ?, ?, ?) ON CONFLICT(provider_payment_id) DO NOTHING`,
    o.id, rzp.order_id, rzp.id, rzp.amount, rzp.method, now, now,
  );
  if (!ins.meta.changes) {
    const existing = await first<any>(db, "SELECT status FROM payments WHERE provider_payment_id = ?", rzp.id);
    if (existing?.status === "captured") return { ok: true, duplicate: true, order_number: o.order_number };
    await run(db, "UPDATE payments SET status = 'captured', updated_at = ? WHERE provider_payment_id = ?", now, rzp.id);
  }
  // Only the first captured payment counts towards amount_paid (guards against double capture).
  const upd = await run(db, "UPDATE orders SET amount_paid_paise = total_paise, payment_status = 'paid', updated_at = ? WHERE id = ? AND payment_status != 'paid'", now, o.id);
  await run(db, "UPDATE payments SET status = 'superseded' WHERE order_id = ? AND provider = 'razorpay' AND status = 'created'", o.id);
  if (!upd.meta.changes) return { ok: true, duplicate: true, order_number: o.order_number };

  if (o.status === "pending_payment") {
    const next = o.rx_review_status === "pending" ? "placed" : "confirmed";
    await transitionOrder(ctx, { order_id: o.id, to_status: next, note: `Payment ${rzp.id} captured (${rzp.method})` }, { system: true });
    const fresh = await first<any>(db, "SELECT * FROM orders WHERE id = ?", o.id);
    const notify = await orderNotificationStmts(env, fresh, "payment_received");
    if (notify.length) await batch(db, notify);
  } else {
    // Paid after the hold expired/cancelled: flag for refund or reinstatement; never silently keep money.
    await batch(db, [
      orderNoteStmt(db, o.id, "system", "system", `Payment ${rzp.id} (₹${(rzp.amount / 100).toFixed(2)}) arrived after the order was ${o.status}. Refund it or recreate the order.`, now),
      auditStmt(ctx, { action: "payment.late", resourceType: "order", resourceId: o.order_number, detail: rzp.id }),
    ]);
  }
  return { ok: true, duplicate: false, order_number: o.order_number };
}

export const VerifyInput = z.object({
  order_number: z.string().max(40),
  razorpay_order_id: z.string().max(60),
  razorpay_payment_id: z.string().max(60),
  razorpay_signature: z.string().max(200),
});

/** Checkout success callback: verify signature, then the payment itself, server-side. */
export async function verifyCheckoutPayment(env: Env, input: z.infer<typeof VerifyInput>) {
  const o = await first<any>(env.DB, "SELECT id, order_number, razorpay_order_id FROM orders WHERE order_number = ?", input.order_number);
  if (!o || o.razorpay_order_id !== input.razorpay_order_id) throw invalid("Payment does not match this order");
  if (!(await verifyCheckoutSignature(env, input.razorpay_order_id, input.razorpay_payment_id, input.razorpay_signature))) {
    throw new AppError("PAYMENT_ERROR", "Payment signature verification failed");
  }
  const p = await fetchPayment(env, input.razorpay_payment_id);
  if (p.order_id !== input.razorpay_order_id) throw new AppError("PAYMENT_ERROR", "Payment belongs to a different order");
  const r = await applyCapturedPayment(env, p, "checkout");
  if (!r.ok) throw new AppError("PAYMENT_ERROR", r.reason === "payment_authorized" ? "Payment is still processing; we will confirm shortly" : `Payment not completed (${r.reason})`);
  return r;
}

/** Ask Razorpay directly for an order's payments (timeouts, missed webhooks). */
export async function reconcileRazorpayOrder(ctx: Ctx, razorpayOrderId: string): Promise<boolean> {
  const { items } = await fetchOrderPayments(ctx.env, razorpayOrderId);
  const captured = items.find((p) => p.status === "captured");
  if (captured) {
    const r = await applyCapturedPayment(ctx.env, captured, "reconcile");
    return r.ok;
  }
  for (const p of items.filter((x) => x.status === "failed")) await applyCapturedPayment(ctx.env, p, "reconcile");
  return false;
}

/** Razorpay webhook: signature already verified by the route; dedupe by event id. */
export async function handleRazorpayEvent(env: Env, eventId: string, body: any) {
  const db = env.DB;
  const ins = await run(db, "INSERT INTO webhook_events (provider, event_id, event_type, status, received_at) VALUES ('razorpay', ?, ?, 'processing', ?) ON CONFLICT(provider, event_id) DO NOTHING", eventId, String(body?.event ?? "unknown"), nowIso());
  if (!ins.meta.changes) return { duplicate: true };
  let status = "processed";
  let error: string | null = null;
  try {
    const event = String(body?.event ?? "");
    const payment = body?.payload?.payment?.entity as RzpPayment | undefined;
    if ((event === "payment.captured" || event === "order.paid") && payment) {
      // Never trust the webhook body alone for money: re-fetch the payment from the API.
      const fresh = await fetchPayment(env, payment.id);
      const r = await applyCapturedPayment(env, fresh, "webhook");
      if (!r.ok) status = `ignored:${r.reason}`;
    } else if (event === "payment.failed" && payment) {
      await applyCapturedPayment(env, { ...payment, status: "failed" }, "webhook");
    } else if (event.startsWith("refund.")) {
      const refund = body?.payload?.refund?.entity;
      if (refund?.id) {
        const st = event === "refund.processed" ? "processed" : event === "refund.failed" ? "failed" : "pending";
        await run(db, "UPDATE refunds SET status = ?, updated_at = ? WHERE provider_refund_id = ?", st, nowIso(), refund.id);
      }
    } else status = "ignored";
  } catch (e) {
    status = "error";
    error = (e as Error).message;
  }
  await run(db, "UPDATE webhook_events SET status = ?, error = ? WHERE provider = 'razorpay' AND event_id = ?", status, error, eventId);
  if (status === "error") {
    // Let Razorpay retry: delete the dedupe row so the retry is processed.
    await run(db, "DELETE FROM webhook_events WHERE provider = 'razorpay' AND event_id = ?", eventId);
    throw new AppError("INTERNAL", error ?? "webhook processing failed");
  }
  return { duplicate: false, status };
}

// ── COD / manual collection ──
export const CodInput = z.object({
  order_id: z.number().int().optional(),
  order_number: z.string().optional(),
  amount_paise: z.number().int().positive(),
  method: z.enum(["cash", "upi", "card"]).default("cash"),
  collected_at: z.string().datetime().optional(),
  note: z.string().max(300).optional(),
});

export async function recordCodCollection(ctx: Ctx, input: z.infer<typeof CodInput>) {
  requirePerm(ctx, "payments:write");
  const o = input.order_id
    ? await first<any>(ctx.db, "SELECT * FROM orders WHERE id = ?", input.order_id)
    : await first<any>(ctx.db, "SELECT * FROM orders WHERE order_number = ?", input.order_number ?? "");
  assert(o, notFound("Order"));
  if (!["cod", "cash", "upi_manual", "card_manual"].includes(o.payment_method)) throw invalid("This order was paid online; COD collection does not apply");
  if (["cancelled", "returned"].includes(o.status)) throw invalid(`Order is ${o.status}`);
  const outstanding = o.total_paise - o.amount_paid_paise;
  if (outstanding <= 0) throw invalid("Nothing outstanding on this order");
  if (input.amount_paise > outstanding) throw invalid(`Amount exceeds outstanding balance (₹${(outstanding / 100).toFixed(2)})`);
  const now = nowIso();
  const paid = o.amount_paid_paise + input.amount_paise;
  // Compare-and-set on the amount we read, so two simultaneous entries cannot both count. D1: each later
  // statement runs only when the one before it wrote its row (changes() = 1, same batch). PostgreSQL: one
  // statement whose inserts read from the UPDATE's RETURNING (no row back → nothing inserted).
  const upd = ["UPDATE orders SET amount_paid_paise = ?, payment_status = ?, updated_at = ? WHERE id = ? AND amount_paid_paise = ?",
    paid, paid >= o.total_paise ? "paid" : "partially_paid", now, o.id, o.amount_paid_paise] as const;
  const pay = [`INSERT INTO payments (order_id, provider, amount_paise, status, method, collected_by, collected_at, created_at, updated_at)
                  SELECT ?, 'cod', ?, 'collected', ?, ?, ?, ?, ?`, o.id, input.amount_paise, input.method, ctx.actor.label, input.collected_at ?? now, now, now] as const;
  const note = [`INSERT INTO order_events (order_id, kind, actor_type, actor_label, note, created_at) SELECT ?, 'note', ?, ?, ?, ?`,
    o.id, ctx.actor.type, ctx.actor.label, `COD collected ₹${(input.amount_paise / 100).toFixed(2)} (${input.method})${input.note ? `: ${input.note}` : ""}`, now] as const;
  const auditEntry = { action: "payment.cod_collected", resourceType: "order", resourceId: o.order_number, after: { amount_paise: input.amount_paise, method: input.method } };
  let changed: number;
  if (ctx.db.dialect === "postgres") {
    const a = auditStmt(ctx, { ...auditEntry, onlyIf: "EXISTS (SELECT 1 FROM u)" });
    const res = await batch(ctx.db, [
      stmt(ctx.db, `WITH u AS (${upd[0]} RETURNING id),
                         p AS (${pay[0]} FROM u),
                         n AS (${note[0]} FROM u),
                         a AS (${a.sql})
                    SELECT COUNT(*) AS n FROM u`, ...upd.slice(1), ...pay.slice(1), ...note.slice(1), ...a.params),
    ]);
    changed = Number(res[0].results[0]?.n ?? 0);
  } else {
    const res = await batch(ctx.db, [
      stmt(ctx.db, upd[0], ...upd.slice(1)),
      stmt(ctx.db, `${pay[0]} WHERE changes() = 1`, ...pay.slice(1)),
      stmt(ctx.db, `${note[0]} WHERE changes() = 1`, ...note.slice(1)),
      auditStmt(ctx, { ...auditEntry, onlyIf: "changes() = 1" }),
    ]);
    changed = res[0].meta.changes;
  }
  if (!changed) throw new AppError("CONFLICT", "The order's payment was updated at the same time; reload and try again");
  return { order_number: o.order_number, amount_paid_paise: paid, outstanding_paise: o.total_paise - paid, payment_status: paid >= o.total_paise ? "paid" : "partially_paid" };
}

export async function listPayments(ctx: Ctx, input: { order_id?: number; provider?: string; status?: string; from?: string; to?: string; page?: number; limit?: number }) {
  requirePerm(ctx, "payments:read");
  const p = paging(input);
  const w: string[] = [];
  const params: unknown[] = [];
  if (input.order_id) { w.push("p.order_id = ?"); params.push(input.order_id); }
  if (input.provider) { w.push("p.provider = ?"); params.push(input.provider); }
  if (input.status) { w.push("p.status = ?"); params.push(input.status); }
  if (input.from) { w.push("p.created_at >= ?"); params.push(input.from); }
  if (input.to) { w.push("p.created_at < ?"); params.push(input.to); }
  const rows = await all(
    ctx.db,
    `SELECT p.*, o.order_number FROM payments p JOIN orders o ON o.id = p.order_id ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY p.id DESC LIMIT ? OFFSET ?`,
    ...params, p.limit + 1, p.offset,
  );
  return pageResult(rows, p);
}

// ── Refunds: preview → human approval → confirm ──
export const RefundPreviewInput = z.object({
  order_id: z.number().int().optional(),
  order_number: z.string().optional(),
  amount_paise: z.number().int().positive().optional().describe("Defaults to the full refundable amount"),
  reason: z.string().min(5).max(300),
});

export async function previewRefund(ctx: Ctx, input: z.infer<typeof RefundPreviewInput>) {
  requirePerm(ctx, "refunds:request");
  const o = input.order_id
    ? await first<any>(ctx.db, "SELECT * FROM orders WHERE id = ?", input.order_id)
    : await first<any>(ctx.db, "SELECT * FROM orders WHERE order_number = ?", input.order_number ?? "");
  assert(o, notFound("Order"));
  const refundable = o.amount_paid_paise - o.amount_refunded_paise;
  if (refundable <= 0) throw invalid("Nothing has been paid (or everything is already refunded) on this order");
  const amount = input.amount_paise ?? refundable;
  if (amount > refundable) throw invalid(`Maximum refundable is ₹${(refundable / 100).toFixed(2)}`);
  const rzp = o.payment_method === "razorpay" ? await first<any>(ctx.db, "SELECT id, provider_payment_id FROM payments WHERE order_id = ? AND provider = 'razorpay' AND status = 'captured' ORDER BY id LIMIT 1", o.id) : null;
  const method = rzp ? "razorpay" : o.payment_method === "upi_manual" ? "upi_manual" : "cash";
  const payload = { order_id: o.id, order_number: o.order_number, amount_paise: amount, reason: input.reason, method, payment_id: rzp?.id ?? null, provider_payment_id: rzp?.provider_payment_id ?? null };
  const summary = `Refund ₹${(amount / 100).toFixed(2)} on order ${o.order_number} via ${method === "razorpay" ? "Razorpay (to original payment method)" : method} — ${input.reason}`;
  const approval = await createApproval(ctx, { action: "refund", resourceType: "order", resourceId: o.order_number, payload, summary });
  return { preview: { ...payload, refundable_paise: refundable, order_status: o.status }, summary, ...approval };
}

export async function confirmRefund(ctx: Ctx, input: { approval_token?: string; approval_id?: number }) {
  const s = await getSettings(ctx.db);
  const claim = await claimApproval(ctx, { token: input.approval_token, id: input.approval_id }, "refund", { mcpConfirmMode: s.messaging.mcp_confirm_mode });
  if (claim.alreadyExecuted) return { already_executed: true, result: claim.result };
  const p = claim.payload;
  const o = await first<any>(ctx.db, "SELECT * FROM orders WHERE id = ?", p.order_id);
  try {
    assert(o, notFound("Order"));
    if (p.amount_paise > o.amount_paid_paise - o.amount_refunded_paise) throw invalid("Refundable amount changed since preview; create a new preview");
    const now = nowIso();
    let providerRefundId: string | null = null;
    let status = "processed";
    if (p.method === "razorpay") {
      // Razorpay refuses a receipt it has seen before. Request ids alone repeat when two databases share one account.
      const r = await createRefund(ctx.env, p.provider_payment_id, p.amount_paise, { order_number: o.order_number, reason: p.reason.slice(0, 200) }, `rf_${o.order_number}_${claim.row.id}`);
      providerRefundId = r.id;
      status = r.status === "processed" ? "processed" : "pending";
    }
    const refunded = o.amount_refunded_paise + p.amount_paise;
    await batch(ctx.db, [
      stmt(ctx.db, "INSERT INTO refunds (order_id, payment_id, amount_paise, reason, method, status, provider_refund_id, approval_id, requested_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        o.id, p.payment_id, p.amount_paise, p.reason, p.method, status, providerRefundId, claim.row.id, claim.row.requested_by, now, now),
      stmt(ctx.db, "UPDATE orders SET amount_refunded_paise = ?, payment_status = ?, updated_at = ? WHERE id = ? AND amount_refunded_paise = ?",
        refunded, refunded >= o.amount_paid_paise ? "refunded" : "partially_refunded", now, o.id, o.amount_refunded_paise),
      customerStatsStmt(ctx.db, o.customer_id),
      auditStmt(ctx, { action: "refund.execute", resourceType: "order", resourceId: o.order_number, after: { amount_paise: p.amount_paise, method: p.method, provider_refund_id: providerRefundId, approval_id: claim.row.id } }),
    ]);
    const result = { order_number: o.order_number, amount_paise: p.amount_paise, method: p.method, status, provider_refund_id: providerRefundId };
    await finishApproval(ctx, claim.row.id, true, result);
    return { already_executed: false, result };
  } catch (e) {
    await finishApproval(ctx, claim.row.id, false, { error: (e as Error).message });
    throw e;
  }
}

/** Re-sync with the order flow: cancel + full refund helper used by the admin UI. */
export async function cancelOrderAndRefundPreview(ctx: Ctx, orderId: number, reason: string) {
  await transitionOrder(ctx, { order_id: orderId, to_status: "cancelled", note: reason });
  const o = await first<any>(ctx.db, "SELECT amount_paid_paise, amount_refunded_paise FROM orders WHERE id = ?", orderId);
  if (o && o.amount_paid_paise - o.amount_refunded_paise > 0) return previewRefund(ctx, { order_id: orderId, reason });
  return null;
}
