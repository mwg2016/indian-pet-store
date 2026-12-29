import { all, can, type Ctx, first, LIKE_ESC, likeText, paging, pageResult, pick, requirePerm } from "../lib/context";
import { addDaysIso, istDate, istToUtcIso, nowIso } from "../lib/time";
import { storageUsage } from "./housekeeping";
import { dailyUsage } from "./usage";
import { inventoryReport } from "./inventory";
import { messageSpend } from "./messaging";
import { reminderStats } from "./reminders";

const COUNTED = "o.status NOT IN ('cancelled','pending_payment')";

function range(input: { from?: string; to?: string }) {
  const to = input.to ?? nowIso();
  const from = input.from ?? addDaysIso(to, -30);
  return { from, to };
}

export async function salesSummary(ctx: Ctx, input: { from?: string; to?: string }) {
  requirePerm(ctx, "reports:read");
  const { from, to } = range(input);
  const [totals, refunds, byDay, topProducts, topCategories, newVsReturning, pipeline, cod, failures] = await Promise.all([
    first<any>(ctx.db, `SELECT COUNT(*) AS orders, SUM(CASE WHEN status IN ('delivered','completed') THEN 1 ELSE 0 END) AS delivered,
                               COALESCE(SUM(total_paise),0) AS gross_paise, COALESCE(SUM(discount_paise),0) AS discounts_paise,
                               COALESCE(SUM(delivery_fee_paise),0) AS delivery_fees_paise, COALESCE(SUM(tax_paise),0) AS tax_paise
                        FROM orders o WHERE ${COUNTED} AND placed_at >= ? AND placed_at < ?`, from, to),
    first<any>(ctx.db, "SELECT COUNT(*) AS refunds, COALESCE(SUM(amount_paise),0) AS refunded_paise FROM refunds WHERE status != 'failed' AND created_at >= ? AND created_at < ?", from, to),
    all(ctx.db, `SELECT ${pick(ctx.db, "date(placed_at, '+330 minutes')", "to_char(placed_at::timestamptz AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')")} AS day, COUNT(*) AS orders, SUM(total_paise) AS gross_paise
                 FROM orders o WHERE ${COUNTED} AND placed_at >= ? AND placed_at < ? GROUP BY day ORDER BY day`, from, to),
    all(ctx.db, `SELECT oi.product_id, MAX(oi.product_name) AS product_name, SUM(oi.quantity) AS units, SUM(oi.line_total_paise) AS revenue_paise
                 FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE ${COUNTED} AND o.placed_at >= ? AND o.placed_at < ?
                 GROUP BY oi.product_id ORDER BY revenue_paise DESC LIMIT 10`, from, to),
    all(ctx.db, `SELECT MAX(c.name) AS category, SUM(oi.line_total_paise) AS revenue_paise, SUM(oi.quantity) AS units
                 FROM order_items oi JOIN orders o ON o.id = oi.order_id LEFT JOIN categories c ON c.id = oi.category_id
                 WHERE ${COUNTED} AND o.placed_at >= ? AND o.placed_at < ? GROUP BY oi.category_id ORDER BY revenue_paise DESC LIMIT 10`, from, to),
    first<any>(ctx.db, `SELECT COUNT(DISTINCT CASE WHEN c.first_order_at >= ? THEN o.customer_id END) AS new_customers,
                               COUNT(DISTINCT CASE WHEN c.first_order_at < ? THEN o.customer_id END) AS returning_customers
                        FROM orders o JOIN customers c ON c.id = o.customer_id WHERE ${COUNTED} AND o.placed_at >= ? AND o.placed_at < ?`, from, from, from, to),
    all(ctx.db, "SELECT status, COUNT(*) AS n FROM orders WHERE status IN ('pending_payment','placed','confirmed','processing','out_for_delivery','return_requested') GROUP BY status"),
    first<any>(ctx.db, `SELECT COUNT(*) AS orders, COALESCE(SUM(total_paise - amount_paid_paise),0) AS outstanding_paise FROM orders
                        WHERE payment_method IN ('cod','cash','upi_manual','card_manual') AND amount_paid_paise < total_paise AND status NOT IN ('cancelled','returned')`),
    first<any>(ctx.db, "SELECT COUNT(*) AS n FROM payments WHERE status = 'failed' AND created_at >= ? AND created_at < ?", from, to),
  ]);
  const gross = totals?.gross_paise ?? 0;
  const net = gross - (refunds?.refunded_paise ?? 0);
  return {
    from,
    to,
    orders: totals?.orders ?? 0,
    delivered_orders: totals?.delivered ?? 0,
    gross_sales_paise: gross,
    refunds_paise: refunds?.refunded_paise ?? 0,
    net_sales_paise: net,
    average_order_value_paise: totals?.orders ? Math.round(gross / totals.orders) : 0,
    discounts_paise: totals?.discounts_paise ?? 0,
    delivery_fees_paise: totals?.delivery_fees_paise ?? 0,
    gst_included_paise: totals?.tax_paise ?? 0,
    new_customers: newVsReturning?.new_customers ?? 0,
    returning_customers: newVsReturning?.returning_customers ?? 0,
    by_day: byDay,
    top_products: topProducts,
    top_categories: topCategories,
    open_pipeline: Object.fromEntries((pipeline as any[]).map((r) => [r.status, r.n])),
    cod_outstanding: cod,
    payment_failures: failures?.n ?? 0,
  };
}

export async function customerMetrics(ctx: Ctx, input: { from?: string; to?: string }) {
  requirePerm(ctx, "reports:read");
  const { from, to } = range(input);
  const [totals, consents, topCustomers] = await Promise.all([
    first<any>(ctx.db, `SELECT COUNT(*) AS customers, SUM(CASE WHEN order_count > 1 THEN 1 ELSE 0 END) AS repeat_customers,
                               SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END) AS new_in_range,
                               SUM(CASE WHEN order_count = 0 THEN 1 ELSE 0 END) AS never_ordered
                        FROM customers WHERE status = 'active'`, from, to),
    all(ctx.db, pick(ctx.db,
      "SELECT e.key AS category, SUM(json_extract(e.value, '$.granted')) AS opted_in, COUNT(*) - SUM(json_extract(e.value, '$.granted')) AS opted_out FROM customers, json_each(customers.consents) AS e GROUP BY e.key",
      "SELECT e.key AS category, SUM((e.value->>'granted')::bigint) AS opted_in, COUNT(*) - SUM((e.value->>'granted')::bigint) AS opted_out FROM customers, jsonb_each(customers.consents) AS e(key, value) GROUP BY e.key")),
    all(ctx.db, "SELECT id, name, order_count, total_spent_paise, last_order_at FROM customers WHERE status = 'active' ORDER BY total_spent_paise DESC LIMIT 10"),
  ]);
  return {
    from,
    to,
    ...totals,
    repeat_rate: totals?.customers ? Math.round((1000 * (totals.repeat_customers ?? 0)) / totals.customers) / 10 : 0,
    consents,
    top_customers: topCustomers,
  };
}

export async function dashboard(ctx: Ctx, input: { from?: string; to?: string }) {
  requirePerm(ctx, "reports:read");
  const today = istToUtcIso(istDate(nowIso()));
  const [sales, todaySales, inventory, reminders, spend, campaigns, pending, storage, usage] = await Promise.all([
    salesSummary(ctx, input),
    first<any>(ctx.db, `SELECT COUNT(*) AS orders, COALESCE(SUM(total_paise),0) AS gross_paise FROM orders o WHERE ${COUNTED} AND placed_at >= ?`, today),
    inventoryReport(ctx),
    reminderStats(ctx.db),
    messageSpend(ctx, input),
    all(ctx.db, `SELECT c.id, c.name, c.status, c.spent_millipaise,
                   (SELECT COUNT(*) FROM campaign_recipients r WHERE r.campaign_id = c.id AND r.status IN ('delivered','read')) AS delivered,
                   (SELECT COUNT(*) FROM campaign_recipients r WHERE r.campaign_id = c.id) AS recipients
                 FROM campaigns c ORDER BY c.id DESC LIMIT 5`),
    first<any>(ctx.db, `SELECT (SELECT COUNT(*) FROM approval_requests WHERE status = 'pending' AND expires_at > ?) AS approvals,
                               (SELECT COUNT(*) FROM orders WHERE rx_review_status = 'pending' AND status NOT IN ('cancelled')) AS rx_reviews,
                               (SELECT COUNT(*) FROM outbox_jobs WHERE status IN ('failed','dead','ambiguous')) AS failed_messages,
                               (SELECT COALESCE(SUM(unread_count),0) FROM whatsapp_conversations WHERE unread_count > 0) AS unread_messages`, nowIso()),
    storageUsage(ctx.db, ctx.env.DB_STORAGE_LIMIT_MB),
    dailyUsage(ctx.db, ctx.env.USAGE_LIMITS),
  ]);
  return {
    sales, today: todaySales, inventory: inventory.totals, inventory_warnings: inventory.warnings.slice(0, 10), reminders, message_spend: spend, campaigns, attention: pending,
    storage: { db_bytes: storage.db_bytes, limit_bytes: storage.limit_bytes, pct: storage.pct, level: storage.level },
    usage,
  };
}

/**
 * Counters for the admin menu. One query of indexed counts over small subsets (open orders, due
 * reminders, unread conversations, pending approvals); counts the user may not see are skipped.
 */
export async function adminBadges(ctx: Ctx) {
  const now = nowIso();
  const parts: string[] = [];
  const params: unknown[] = [];
  if (can(ctx, "orders:read")) parts.push("(SELECT COUNT(*) FROM orders WHERE status IN ('placed','confirmed','processing','out_for_delivery')) AS open_orders");
  if (can(ctx, "orders:read")) parts.push("(SELECT COUNT(*) FROM orders WHERE rx_review_status = 'pending' AND status NOT IN ('cancelled','returned')) AS pending_prescriptions");
  if (can(ctx, "reminders:read")) { parts.push("(SELECT COUNT(*) FROM reminders WHERE status = 'scheduled' AND due_at <= ?) AS due_reminders"); params.push(now); }
  if (can(ctx, "messages:read")) parts.push("(SELECT COALESCE(SUM(unread_count),0) FROM whatsapp_conversations WHERE unread_count > 0) AS unread_messages");
  if (can(ctx, "approvals:decide")) { parts.push("(SELECT COUNT(*) FROM approval_requests WHERE status = 'pending' AND expires_at > ?) AS pending_approvals"); params.push(now); }
  if (!parts.length) return {};
  return (await first<Record<string, number>>(ctx.db, `SELECT ${parts.join(", ")}`, ...params)) ?? {};
}

export async function auditLog(ctx: Ctx, input: { resource_type?: string; resource_id?: string; actor?: string; action?: string; source?: string; from?: string; to?: string; page?: number; limit?: number }) {
  requirePerm(ctx, "audit:read");
  const p = paging(input);
  const w: string[] = [];
  const params: unknown[] = [];
  if (input.resource_type) { w.push("resource_type = ?"); params.push(input.resource_type); }
  if (input.resource_id) { w.push("resource_id = ?"); params.push(input.resource_id); }
  if (input.actor) { w.push(`actor_label LIKE ? ${LIKE_ESC}`); params.push(`%${likeText(input.actor)}%`); }
  if (input.action) { w.push(`action LIKE ? ${LIKE_ESC}`); params.push(`${likeText(input.action)}%`); }
  if (input.source) { w.push("source = ?"); params.push(input.source); }
  if (input.from) { w.push("created_at >= ?"); params.push(input.from); }
  if (input.to) { w.push("created_at < ?"); params.push(input.to); }
  const rows = await all(ctx.db, `SELECT * FROM audit_logs ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY id DESC LIMIT ? OFFSET ?`, ...params, p.limit + 1, p.offset);
  return pageResult(rows, p);
}
