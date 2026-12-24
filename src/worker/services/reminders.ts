import { z } from "zod";
import type { Env } from "../env";
import { all, assert, auditStmt, batch, type Ctx, first, paging, pageResult, requirePerm, run, stmt } from "../lib/context";
import { blocked, invalid, notFound } from "../lib/errors";
import { addDaysIso, computeReminderDue, istToUtcIso, nowIso } from "../lib/time";
import { isRegulated } from "./catalog";
import { currentConsents } from "./customers";
import { preferenceLink, prepareSend } from "./messaging";
import { getSettings } from "./settings";
import type { Db, DbStatement } from "../lib/db";
import { ID_SPAN, jpath, VARIANTS_BY_ID } from "../lib/variants";

/**
 * Replenishment reminders are customer preferences tied to a delivered line item.
 * They never place orders, bill, or imply treatment continuation. Medicine lines produce
 * internal-only reminders (staff review), never WhatsApp prompts, unless compliance clears it.
 */

/** Statements that activate reminders for an order that has just been delivered. */
export async function activationStmts(env: Env, orderId: number, deliveredAt: string, actorLabel: string): Promise<DbStatement[]> {
  const db = env.DB;
  const s = await getSettings(db);
  if (!s.reminders.enabled) return [];
  const order = await first<any>(db, "SELECT id, customer_id FROM orders WHERE id = ?", orderId);
  if (!order) return [];
  const items = await all<any>(db, "SELECT * FROM order_items WHERE order_id = ? AND reminder_eligible = 1", orderId);
  if (!items.length) return [];
  const consents = await currentConsents(db, order.customer_id);
  if (!consents.reminders) return []; // no valid opt-in → no reminder
  const consentEvent = await first<{ event_id: number }>(db, `SELECT ${jpath(db, "consents", "reminders.event_id", "int")} AS event_id FROM customers WHERE id = ? AND ${jpath(db, "consents", "reminders.granted", "int")} = 1`, order.customer_id);
  const now = nowIso();
  const out: DbStatement[] = [];
  for (const it of items) {
    const { dueAt } = computeReminderDue(deliveredAt, it.reminder_duration_days, it.reminder_lead_days, s.messaging.send_window_start_hour);
    const internalOnly = isRegulated(it.medicine_class) && !s.compliance.medicine_whatsapp_cleared ? 1 : 0;
    // A newer delivered purchase of the same SKU replaces the older pending reminder.
    out.push(
      stmt(db, `UPDATE reminders SET status = 'superseded', status_reason = 'repeat_purchase', updated_at = ? WHERE customer_id = ? AND variant_id = ? AND status IN ('scheduled','paused')`, now, order.customer_id, it.variant_id),
      // Conversion tracking: a reminder already sent for this SKU led to this purchase.
      stmt(db, `UPDATE reminders SET converted_order_id = ?, updated_at = ? WHERE customer_id = ? AND variant_id = ? AND status = 'sent' AND converted_order_id IS NULL AND sent_at >= ?`, orderId, now, order.customer_id, it.variant_id, addDaysIso(now, -60)),
      stmt(
        db,
        `INSERT INTO reminders (customer_id, order_id, order_item_id, variant_id, product_name, status, delivered_at, duration_days, lead_days, due_at, channel, internal_only, consent_event_id, template_name, repeat_allowed, created_by, created_at, updated_at)
         SELECT ?,?,?,?,?, 'scheduled', ?,?,?,?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM reminders WHERE order_item_id = ?)`,
        order.customer_id, orderId, it.id, it.variant_id, `${it.product_name} (${it.variant_title})`, deliveredAt, it.reminder_duration_days, it.reminder_lead_days, dueAt,
        internalOnly ? "internal" : "whatsapp", internalOnly, consentEvent?.event_id ?? null, it.reminder_template ?? null, it.reminder_repeat_allowed ? 1 : 0, actorLabel, now, now, it.id,
      ),
    );
  }
  return out;
}

/** Cron: claim due reminders in small batches, re-check everything, enqueue approved template. */
export async function queueDueReminders(env: Env, limit = 20) {
  const db = env.DB;
  const s = await getSettings(db);
  const now = nowIso();
  const due = await all<any>(
    db,
    `SELECT r.*, c.name AS customer_name, c.phone_e164, c.status AS customer_status, x.is_active AS variant_active, x.product_status, x.medicine_class
     FROM reminders r JOIN customers c ON c.id = r.customer_id
     LEFT JOIN product_variants x ON x.product_id = r.variant_id / ${ID_SPAN} AND x.id = r.variant_id
     WHERE r.status = 'scheduled' AND r.due_at <= ? ORDER BY r.due_at LIMIT ?`,
    now, limit,
  );
  let queued = 0, skipped = 0, internal = 0;
  for (const r of due) {
    // Claim (exactly once even if two cron runs overlap).
    const claim = await run(db, "UPDATE reminders SET status = 'queued', updated_at = ? WHERE id = ? AND status = 'scheduled'", now, r.id);
    if (!claim.meta.changes) continue;
    const skip = async (reason: string) => {
      skipped++;
      await run(db, "UPDATE reminders SET status = 'skipped', status_reason = ?, updated_at = ? WHERE id = ?", reason, now, r.id);
    };
    if (r.customer_status !== "active") { await skip("customer_inactive"); continue; }
    if (!s.reminders.enabled) { await skip("reminders_disabled"); continue; }
    if (r.internal_only || isRegulated(r.medicine_class ?? "ordinary")) {
      // Medicine: visible to staff for administrative review only.
      internal++;
      await run(db, "UPDATE reminders SET status_reason = 'internal_review', internal_only = 1, updated_at = ? WHERE id = ?", now, r.id);
      continue;
    }
    if (!r.variant_active || r.product_status !== "published") { await skip("product_unavailable"); continue; }
    const consents = await currentConsents(db, r.customer_id);
    if (!consents.reminders) { await skip("opted_out"); continue; }
    const prepared = await prepareSend(db, {
      customerId: r.customer_id,
      phone: r.phone_e164,
      purpose: "reminder",
      templateName: r.template_name || s.reminders.default_template,
      values: { name: String(r.customer_name).split(" ")[0], pet_food: r.product_name, product: r.product_name, link: await preferenceLink(env, r.customer_id) },
      relatedType: "reminder",
      relatedId: r.id,
      dedupeKey: `reminder:${r.id}`,
    });
    if (!prepared.stmt) { await skip(prepared.skipped ?? "not_sendable"); continue; }
    const stmts = [prepared.stmt];
    if (r.repeat_allowed) {
      // Explicitly enabled repeats: schedule the next one; any new purchase supersedes it.
      stmts.push(
        stmt(db, `INSERT INTO reminders (customer_id, order_id, order_item_id, variant_id, product_name, status, delivered_at, duration_days, lead_days, due_at, channel, consent_event_id, template_name, repeat_allowed, created_by, created_at, updated_at)
                  SELECT customer_id, order_id, NULL, variant_id, product_name, 'scheduled', delivered_at, duration_days, lead_days, ?, channel, consent_event_id, template_name, 1, 'system:repeat', ?, ? FROM reminders WHERE id = ?
                  AND (SELECT COUNT(*) FROM reminders WHERE order_id IS NOT DISTINCT FROM ? AND variant_id = ? AND created_by = 'system:repeat') < 3`,
          addDaysIso(r.due_at, r.duration_days), now, now, r.id, r.order_id, r.variant_id),
      );
    }
    await batch(db, stmts);
    queued++;
  }
  return { due: due.length, queued, skipped, internal };
}

// ── Admin / MCP operations ──
export const ReminderListInput = z.object({
  status: z.enum(["scheduled", "queued", "sent", "failed", "cancelled", "paused", "superseded", "skipped", "due", "internal_review"]).optional(),
  customer_id: z.number().int().optional(),
  variant_id: z.number().int().optional(),
  due_before: z.string().optional(),
  due_after: z.string().optional(),
  page: z.number().int().min(1).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});

export async function listReminders(ctx: Ctx, input: z.infer<typeof ReminderListInput>) {
  requirePerm(ctx, "reminders:read");
  const p = paging(input);
  const w: string[] = [];
  const params: unknown[] = [];
  if (input.status === "due") { w.push("r.status = 'scheduled' AND r.due_at <= ?"); params.push(addDaysIso(nowIso(), 2)); }
  else if (input.status === "internal_review") w.push("r.status = 'queued' AND r.internal_only = 1");
  else if (input.status) { w.push("r.status = ?"); params.push(input.status); }
  if (input.customer_id) { w.push("r.customer_id = ?"); params.push(input.customer_id); }
  if (input.variant_id) { w.push("r.variant_id = ?"); params.push(input.variant_id); }
  if (input.due_before) { w.push("r.due_at < ?"); params.push(input.due_before); }
  if (input.due_after) { w.push("r.due_at >= ?"); params.push(input.due_after); }
  const rows = await all(
    ctx.db,
    `SELECT r.id, r.customer_id, c.name AS customer_name, r.order_id, o.order_number, r.variant_id, r.product_name, r.status, r.status_reason, r.channel, r.internal_only,
            r.delivered_at, r.duration_days, r.lead_days, r.due_at, r.sent_at, r.last_error, r.repeat_allowed, r.converted_order_id, r.created_by, r.created_at
     FROM reminders r JOIN customers c ON c.id = r.customer_id LEFT JOIN orders o ON o.id = r.order_id
     ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY r.due_at DESC LIMIT ? OFFSET ?`,
    ...params, p.limit + 1, p.offset,
  );
  return pageResult(rows, p);
}

export const ReminderCreateInput = z.object({
  customer_id: z.number().int(),
  variant_id: z.number().int(),
  order_id: z.number().int().optional(),
  delivered_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("IST date the item was delivered; defaults to today"),
  duration_days: z.number().int().min(1).max(365).optional(),
  lead_days: z.number().int().min(0).max(30).optional(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Override: IST date to send"),
});

export async function createReminder(ctx: Ctx, input: z.infer<typeof ReminderCreateInput>) {
  requirePerm(ctx, "reminders:write");
  const [c, v] = await Promise.all([
    first<any>(ctx.db, "SELECT id, status FROM customers WHERE id = ?", input.customer_id),
    first<any>(ctx.db, `SELECT x.*, p.name AS product_name, p.medicine_class, p.id AS pid FROM (${VARIANTS_BY_ID(1)}) x JOIN products p ON p.id = x.product_id`, input.variant_id, input.variant_id),
  ]);
  assert(c && c.status === "active", notFound("Customer"));
  assert(v, notFound("Variant"));
  const consents = await currentConsents(ctx.db, input.customer_id);
  if (!consents.reminders) throw blocked("This customer has not opted in to reminders. They can opt in via checkout or their preference link; consent cannot be added on their behalf.");
  const s = await getSettings(ctx.db);
  const rule = await first<any>(ctx.db, "SELECT * FROM reminder_rules WHERE product_id = ? AND (variant_id = ? OR variant_id IS NULL) ORDER BY variant_id IS NULL LIMIT 1", v.pid, v.id);
  const duration = input.duration_days ?? rule?.duration_days;
  const lead = input.lead_days ?? rule?.lead_days ?? 2;
  if (!duration && !input.due_date) throw invalid("Give duration_days (no reminder rule is configured for this product)");
  const deliveredAt = input.delivered_date ? istToUtcIso(input.delivered_date, 12) : nowIso();
  const dueAt = input.due_date ? istToUtcIso(input.due_date, s.messaging.send_window_start_hour) : computeReminderDue(deliveredAt, duration, lead, s.messaging.send_window_start_hour).dueAt;
  const internalOnly = isRegulated(v.medicine_class) && !s.compliance.medicine_whatsapp_cleared ? 1 : 0;
  const ev = await first<{ event_id: number }>(ctx.db, `SELECT ${jpath(ctx.db, "consents", "reminders.event_id", "int")} AS event_id FROM customers WHERE id = ?`, input.customer_id);
  const now = nowIso();
  const r = await run(
    ctx.db,
    `INSERT INTO reminders (customer_id, order_id, variant_id, product_name, status, delivered_at, duration_days, lead_days, due_at, channel, internal_only, consent_event_id, template_name, created_by, created_at, updated_at)
     VALUES (?,?,?,?, 'scheduled', ?,?,?,?,?,?,?,?,?,?,?)`,
    input.customer_id, input.order_id ?? null, v.id, `${v.product_name} (${v.title})`, deliveredAt, duration ?? 0, lead, dueAt, internalOnly ? "internal" : "whatsapp", internalOnly, ev?.event_id ?? null, rule?.template_name ?? null, ctx.actor.label, now, now,
  );
  await batch(ctx.db, [auditStmt(ctx, { action: "reminder.create", resourceType: "reminder", resourceId: r.meta.last_row_id, after: { ...input, due_at: dueAt, internal_only: internalOnly } })]);
  return first(ctx.db, "SELECT * FROM reminders WHERE id = ?", r.meta.last_row_id);
}

export const ReminderActionInput = z.object({
  reminder_id: z.number().int(),
  action: z.enum(["reschedule", "pause", "resume", "cancel", "mark_handled"]),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("For reschedule: new IST date"),
  reason: z.string().max(300).optional(),
});

export async function reminderAction(ctx: Ctx, input: z.infer<typeof ReminderActionInput>) {
  requirePerm(ctx, "reminders:write");
  const r = await first<any>(ctx.db, "SELECT * FROM reminders WHERE id = ?", input.reminder_id);
  assert(r, notFound("Reminder"));
  const s = await getSettings(ctx.db);
  const now = nowIso();
  const allowed: Record<string, string[]> = {
    reschedule: ["scheduled", "paused", "failed", "skipped"],
    pause: ["scheduled"],
    resume: ["paused"],
    cancel: ["scheduled", "paused", "queued", "failed"],
    mark_handled: ["queued"],
  };
  if (!allowed[input.action].includes(r.status)) throw invalid(`Cannot ${input.action} a reminder that is ${r.status}`);
  let sql = "";
  const params: unknown[] = [];
  switch (input.action) {
    case "reschedule": {
      if (!input.due_date) throw invalid("due_date is required");
      const consents = await currentConsents(ctx.db, r.customer_id);
      if (!consents.reminders) throw blocked("Customer has opted out of reminders");
      sql = "UPDATE reminders SET status = 'scheduled', due_at = ?, status_reason = ?, last_error = NULL, updated_at = ? WHERE id = ?";
      params.push(istToUtcIso(input.due_date, s.messaging.send_window_start_hour), input.reason ?? "rescheduled", now, r.id);
      break;
    }
    case "pause": sql = "UPDATE reminders SET status = 'paused', status_reason = ?, updated_at = ? WHERE id = ?"; params.push(input.reason ?? "paused", now, r.id); break;
    case "resume": sql = "UPDATE reminders SET status = 'scheduled', status_reason = NULL, updated_at = ? WHERE id = ?"; params.push(now, r.id); break;
    case "cancel": sql = "UPDATE reminders SET status = 'cancelled', status_reason = ?, updated_at = ? WHERE id = ?"; params.push(input.reason ?? "cancelled_by_staff", now, r.id); break;
    case "mark_handled": sql = "UPDATE reminders SET status = 'sent', sent_at = ?, status_reason = ?, updated_at = ? WHERE id = ?"; params.push(now, input.reason ?? "handled_by_staff", now, r.id); break;
  }
  const stmts = [stmt(ctx.db, sql, ...params)];
  // Suppress a queued send before it goes out.
  if (input.action === "cancel" || input.action === "pause") stmts.push(stmt(ctx.db, "UPDATE outbox_jobs SET status = 'cancelled', last_error = ?, updated_at = ? WHERE related_type = 'reminder' AND related_id = ? AND status = 'pending'", `reminder_${input.action}`, now, r.id));
  if (input.action === "reschedule") stmts.push(stmt(ctx.db, "DELETE FROM outbox_jobs WHERE related_type = 'reminder' AND related_id = ? AND status IN ('cancelled','failed','dead')", r.id));
  stmts.push(auditStmt(ctx, { action: `reminder.${input.action}`, resourceType: "reminder", resourceId: r.id, before: { status: r.status, due_at: r.due_at }, after: input }));
  await batch(ctx.db, stmts);
  return first(ctx.db, "SELECT * FROM reminders WHERE id = ?", r.id);
}

export async function reminderHistory(ctx: Ctx, input: { reminder_id?: number; customer_id?: number }) {
  requirePerm(ctx, "reminders:read");
  if (!input.reminder_id && !input.customer_id) throw invalid("Give reminder_id or customer_id");
  const reminders = await all<any>(ctx.db, `SELECT * FROM reminders WHERE ${input.reminder_id ? "id = ?" : "customer_id = ?"} ORDER BY id DESC LIMIT 50`, input.reminder_id ?? input.customer_id);
  const ids = reminders.map((r) => r.id);
  const [jobs, messages, logs] = ids.length
    ? await Promise.all([
        all(ctx.db, `SELECT id, related_id AS reminder_id, status, attempts, last_error, run_after, updated_at FROM outbox_jobs WHERE related_type = 'reminder' AND related_id IN (${ids.map(() => "?").join(",")})`, ...ids),
        all(ctx.db, `SELECT id, related_id AS reminder_id, status, template_name, error, created_at FROM messages WHERE related_type = 'reminder' AND related_id IN (${ids.map(() => "?").join(",")})`, ...ids),
        all(ctx.db, `SELECT action, actor_label, resource_id AS reminder_id, detail, after_json, created_at FROM audit_logs WHERE resource_type = 'reminder' AND resource_id IN (${ids.map(() => "?").join(",")}) ORDER BY id DESC`, ...ids.map(String)),
      ])
    : [[], [], []];
  return { reminders, outbox: jobs, messages, audit: logs };
}

export async function reminderStats(db: Db) {
  return first(
    db,
    // Separate indexed counts instead of one pass over every reminder ever created (D1 bills rows read).
    `SELECT (SELECT COUNT(*) FROM reminders WHERE status = 'scheduled' AND due_at <= ?) AS due_now,
            (SELECT COUNT(*) FROM reminders WHERE status = 'scheduled') AS scheduled,
            (SELECT COUNT(*) FROM reminders WHERE status = 'sent' AND sent_at >= ?) AS sent_30d,
            (SELECT COUNT(*) FROM reminders WHERE status = 'failed') AS failed,
            (SELECT COUNT(*) FROM reminders WHERE status = 'queued' AND internal_only = 1) AS internal_review,
            (SELECT COUNT(*) FROM reminders WHERE status = 'sent' AND sent_at >= ? AND converted_order_id IS NOT NULL) AS converted_30d`,
    nowIso(), addDaysIso(nowIso(), -30), addDaysIso(nowIso(), -30),
  );
}
