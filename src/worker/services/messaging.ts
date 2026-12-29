import { z } from "zod";
import type { Env } from "../env";
import { all, assert, audit, auditStmt, batch, type Ctx, first, LIKE_ESC, likeText, paging, pageResult, parseJson, requirePerm, run, stmt, systemCtx } from "../lib/context";
import { signToken } from "../lib/crypto";
import { AppError, blocked, invalid, notFound } from "../lib/errors";
import { maskPhone } from "../lib/phone";
import { addMinutes, istDate, istToUtcIso, nextSendWindow, nowIso } from "../lib/time";
import { type ConsentCategory, currentConsents, recordConsent } from "./customers";
import { getSettings } from "./settings";
import { whatsapp } from "./whatsapp";
import type { Db, DbStatement } from "../lib/db";

export const TEMPLATE_PURPOSES = ["order_confirmation", "order_status", "payment_update", "reminder", "marketing", "otp"] as const;
type Purpose = (typeof TEMPLATE_PURPOSES)[number];

const PURPOSE_CONSENT: Record<Purpose, ConsentCategory | null> = {
  order_confirmation: "order_updates",
  order_status: "order_updates",
  payment_update: "order_updates",
  reminder: "reminders",
  marketing: "marketing",
  otp: null, // requested by the customer in the moment
};

export const STATUS_LABEL: Record<string, string> = {
  pending_payment: "awaiting payment",
  placed: "placed",
  confirmed: "confirmed",
  processing: "being packed",
  out_for_delivery: "out for delivery",
  delivered: "delivered",
  completed: "completed",
  cancelled: "cancelled",
  return_requested: "return requested",
  returned: "returned",
};

// ── Templates registry (approval happens externally at Meta; we only list approved ones) ──
export const TemplateInput = z.object({
  id: z.number().int().optional(),
  name: z.string().regex(/^[a-z0-9_]{1,512}$/, "Meta template names are lowercase with underscores"),
  language: z.string().min(2).max(10).default("en"),
  category: z.enum(["utility", "marketing", "authentication"]),
  purpose: z.enum(TEMPLATE_PURPOSES),
  status: z.enum(["approved", "pending", "rejected", "paused", "disabled"]).default("approved"),
  body_preview: z.string().min(1).max(1024),
  variables: z.array(z.string().regex(/^[a-z_]+$/)).max(10).default([]),
  medicine_cleared: z.boolean().default(false).describe("Only with written Meta/legal eligibility for medicine-related content"),
});

export async function listTemplates(ctx: Ctx, input: { purpose?: string; approved_only?: boolean } = {}) {
  requirePerm(ctx, "messages:read");
  const rows = await all<any>(
    ctx.db,
    `SELECT * FROM message_templates WHERE 1=1 ${input.purpose ? "AND purpose = ?" : ""} ${input.approved_only ? "AND status = 'approved'" : ""} ORDER BY purpose, name`,
    ...(input.purpose ? [input.purpose] : []),
  );
  return rows.map((r) => ({ ...r, variables: parseJson(r.variables, []) }));
}

export async function upsertTemplate(ctx: Ctx, input: z.infer<typeof TemplateInput>) {
  requirePerm(ctx, "settings:write");
  if (input.medicine_cleared && !ctx.perms.has("users:manage")) throw blocked("Only the owner can mark a template as cleared for medicine-related content");
  const now = nowIso();
  if (input.id) {
    await run(ctx.db, "UPDATE message_templates SET name=?, language=?, category=?, purpose=?, status=?, body_preview=?, variables=?, medicine_cleared=?, updated_at=? WHERE id=?",
      input.name, input.language, input.category, input.purpose, input.status, input.body_preview, JSON.stringify(input.variables), input.medicine_cleared ? 1 : 0, now, input.id);
  } else {
    await run(ctx.db, "INSERT INTO message_templates (name, language, category, purpose, status, body_preview, variables, medicine_cleared, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      input.name, input.language, input.category, input.purpose, input.status, input.body_preview, JSON.stringify(input.variables), input.medicine_cleared ? 1 : 0, now, now);
  }
  await audit(ctx, { action: "template.upsert", resourceType: "template", resourceId: input.id ?? input.name, after: input });
  return listTemplates(ctx);
}

export function renderPreview(body: string, variables: string[], values: Record<string, string>) {
  return body.replace(/\{\{(\d+)\}\}/g, (_, n) => values[variables[Number(n) - 1]] ?? `{{${n}}}`);
}

async function templateFor(db: Db, purpose: Purpose, name?: string | null) {
  return first<any>(
    db,
    `SELECT * FROM message_templates WHERE status = 'approved' AND ${name ? "name = ?" : "purpose = ?"} ORDER BY language = 'en' DESC LIMIT 1`,
    name ?? purpose,
  );
}

// ── Outbox enqueue ──
interface EnqueueInput {
  customerId: number | null;
  phone: string;
  purpose: Purpose;
  templateName?: string | null;
  values: Record<string, string>;
  relatedType: "order" | "reminder" | "campaign" | "otp";
  relatedId: number | null;
  dedupeKey: string;
  campaignRecipientId?: number;
  runAfter?: string;
}

/** Returns an INSERT for the outbox (dedupe_key UNIQUE ⇒ one send per event), or a skip reason. */
export async function prepareSend(db: Db, e: EnqueueInput): Promise<{ stmt?: DbStatement; skipped?: string }> {
  const consent = PURPOSE_CONSENT[e.purpose];
  if (consent && e.customerId) {
    const c = await currentConsents(db, e.customerId);
    if (!c[consent]) return { skipped: `no_${consent}_consent` };
  }
  const tpl = await templateFor(db, e.purpose, e.templateName);
  if (!tpl) return { skipped: `no_approved_template_for_${e.purpose}` };
  const vars: string[] = parseJson(tpl.variables, []);
  const params = vars.map((v) => e.values[v] ?? "");
  const payload = {
    customer_id: e.customerId,
    phone: e.phone,
    template: tpl.name,
    language: tpl.language,
    category: tpl.category,
    purpose: e.purpose,
    consent_category: consent,
    params,
    preview: renderPreview(tpl.body_preview, vars, e.values),
    campaign_recipient_id: e.campaignRecipientId ?? null,
    campaign_id: e.relatedType === "campaign" ? e.relatedId : null,
  };
  const now = nowIso();
  return {
    stmt: stmt(
      db,
      `INSERT INTO outbox_jobs (kind, payload, dedupe_key, status, attempts, max_attempts, run_after, related_type, related_id, created_at, updated_at)
       VALUES ('wa_template', ?, ?, 'pending', 0, 5, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
      JSON.stringify(payload), e.dedupeKey, e.runAfter ?? now, e.relatedType, e.relatedId, now, now,
    ),
  };
}

export async function orderLink(env: Env, orderNumber: string) {
  const t = await signToken(env.APP_SECRET, { p: "order", o: orderNumber }, 60 * 60 * 24 * 60);
  return `${env.PUBLIC_BASE_URL}/order/${orderNumber}?t=${encodeURIComponent(t)}`;
}

export async function preferenceLink(env: Env, customerId: number) {
  const t = await signToken(env.APP_SECRET, { p: "prefs", c: customerId }, 60 * 60 * 24 * 180);
  return `${env.PUBLIC_BASE_URL}/preferences?t=${encodeURIComponent(t)}`;
}

/**
 * Order notifications (utility). Messages carry only order number + status + secure link;
 * never item names. Orders containing regulated medicine are not messaged on WhatsApp unless
 * the owner has written clearance (the website status page always works).
 */
const PICKUP_STATUS_LABEL: Record<string, string> = { out_for_delivery: "ready for pickup at the store", delivered: "collected" };

export async function orderNotificationStmts(env: Env, order: { id: number; order_number: string; customer_id: number; customer_name: string; customer_phone: string; has_regulated_items: number; total_paise: number; fulfillment_type?: string }, event: string) {
  const s = await getSettings(env.DB);
  const flag = event === "placed" ? "placed" : event;
  if (!(s.messaging.notify_on as Record<string, boolean>)[flag]) return [];
  if (order.has_regulated_items && !s.compliance.medicine_whatsapp_cleared) return [];
  const purpose: Purpose = event === "placed" ? "order_confirmation" : event === "payment_received" ? "payment_update" : "order_status";
  const r = await prepareSend(env.DB, {
    customerId: order.customer_id,
    phone: order.customer_phone,
    purpose,
    values: {
      name: order.customer_name.split(" ")[0],
      order_number: order.order_number,
      status: (order.fulfillment_type === "pickup" && PICKUP_STATUS_LABEL[event]) || STATUS_LABEL[event] || event.replace(/_/g, " "),
      total: `₹${(order.total_paise / 100).toFixed(2)}`,
      link: await orderLink(env, order.order_number),
    },
    relatedType: "order",
    relatedId: order.id,
    dedupeKey: `order:${order.id}:${event}`,
  });
  return r.stmt ? [r.stmt] : [];
}

// ── Outbox processor (cron) ──
async function sentToday(db: Db) {
  const start = istToUtcIso(istDate(nowIso()));
  const r = await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM messages WHERE direction = 'outbound' AND created_at >= ?", start);
  return r?.n ?? 0;
}

export async function processOutbox(env: Env, limit = 15) {
  const db = env.DB;
  const s = await getSettings(db);
  const now = nowIso();
  const owner = crypto.randomUUID();
  // Expired leases: the previous worker may have sent the message → ambiguous, not retried.
  await run(db, "UPDATE outbox_jobs SET status = 'ambiguous', last_error = 'lease expired during send', updated_at = ? WHERE status = 'leased' AND lease_until < ?", now, now);
  const remainingCap = s.messaging.daily_send_cap - (await sentToday(db));
  if (remainingCap <= 0) return { claimed: 0, note: "daily send cap reached" };
  // Atomic claim with a lease.
  await run(
    db,
    `UPDATE outbox_jobs SET status = 'leased', lease_owner = ?, lease_until = ?, attempts = attempts + 1, updated_at = ?
     WHERE id IN (SELECT id FROM outbox_jobs WHERE status = 'pending' AND run_after <= ? ORDER BY id LIMIT ?)`,
    owner, addMinutes(now, 5), now, now, Math.min(limit, remainingCap),
  );
  const jobs = await all<any>(db, "SELECT * FROM outbox_jobs WHERE lease_owner = ? AND status = 'leased'", owner);
  const wa = whatsapp(env);
  let sent = 0;
  for (const job of jobs) {
    const p = parseJson<any>(job.payload, {});
    // Re-check consent, policy and send window at send time (consent may have changed since enqueue).
    const recheck = await recheckBeforeSend(env, job, p);
    if (recheck.cancel) {
      await batch(db, [
        stmt(db, "UPDATE outbox_jobs SET status = 'cancelled', last_error = ?, updated_at = ? WHERE id = ?", recheck.cancel, nowIso(), job.id),
        ...relatedStatusStmts(db, job, p, "skipped", recheck.cancel, null),
      ]);
      continue;
    }
    if (recheck.deferTo) {
      await run(db, "UPDATE outbox_jobs SET status = 'pending', run_after = ?, lease_owner = NULL, lease_until = NULL, attempts = attempts - 1, updated_at = ? WHERE id = ?", recheck.deferTo, nowIso(), job.id);
      continue;
    }
    const outcome = job.kind === "wa_text" ? await wa.sendReply(p.phone, p.text) : await wa.sendTemplate(p.phone, p.template, p.language, p.params ?? []);
    const t = nowIso();
    if (outcome.ok) {
      sent++;
      const rate = (s.messaging.rates_millipaise as Record<string, number>)[p.category] ?? 0;
      const conv = await ensureConversation(db, p.phone, p.customer_id);
      await batch(db, [
        stmt(db, `INSERT INTO messages (conversation_id, customer_id, phone_e164, direction, kind, template_name, category, body, provider_message_id, status, est_cost_millipaise, related_type, related_id, created_at, updated_at)
                  VALUES (?,?,?, 'outbound', ?, ?, ?, ?, ?, 'sent', ?, ?, ?, ?, ?)`,
          conv, p.customer_id, p.phone, job.kind === "wa_text" ? "text" : "template", p.template ?? null, p.category ?? "service", p.preview ?? p.text ?? null, outcome.providerMessageId, rate, job.related_type, job.related_id, t, t),
        stmt(db, "UPDATE whatsapp_conversations SET last_message_at = ?, last_message_preview = ? WHERE id = ?", t, String(p.preview ?? p.text ?? "").slice(0, 120), conv),
        // The payload (rendered text, signed link) is not needed once sent: the messages row is the record.
        stmt(db, "UPDATE outbox_jobs SET status = 'done', payload = '{}', lease_owner = NULL, updated_at = ? WHERE id = ?", t, job.id),
        ...relatedStatusStmts(db, job, p, "sent", null, outcome.providerMessageId),
        ...(p.campaign_id ? [stmt(db, "UPDATE campaigns SET spent_millipaise = spent_millipaise + ? WHERE id = ?", rate, p.campaign_id)] : []),
      ]);
    } else if (outcome.kind === "retryable" && job.attempts < job.max_attempts) {
      const backoff = Math.min(240, 2 ** job.attempts * 5);
      await run(db, "UPDATE outbox_jobs SET status = 'pending', run_after = ?, lease_owner = NULL, last_error = ?, updated_at = ? WHERE id = ?", addMinutes(t, backoff), outcome.error, t, job.id);
    } else {
      const status = outcome.kind === "ambiguous" ? "ambiguous" : outcome.kind === "retryable" ? "dead" : "failed";
      await batch(db, [
        stmt(db, "UPDATE outbox_jobs SET status = ?, lease_owner = NULL, last_error = ?, updated_at = ? WHERE id = ?", status, outcome.error, t, job.id),
        ...relatedStatusStmts(db, job, p, "failed", outcome.error, null),
      ]);
    }
  }
  return { claimed: jobs.length, sent };
}

async function recheckBeforeSend(env: Env, job: any, p: any): Promise<{ cancel?: string; deferTo?: string }> {
  const s = await getSettings(env.DB);
  if (p.consent_category && p.customer_id) {
    const c = await currentConsents(env.DB, p.customer_id);
    if (!c[p.consent_category as ConsentCategory]) return { cancel: "opted_out" };
  }
  const tpl = p.template ? await first<any>(env.DB, "SELECT status FROM message_templates WHERE name = ? AND language = ?", p.template, p.language) : null;
  if (p.template && tpl?.status !== "approved") return { cancel: "template_not_approved" };
  if (job.related_type === "reminder") {
    const r = await first<any>(env.DB, "SELECT status, internal_only FROM reminders WHERE id = ?", job.related_id);
    if (!r || r.status !== "queued") return { cancel: `reminder_${r?.status ?? "missing"}` };
    if (r.internal_only) return { cancel: "internal_only_medicine" };
  }
  if (job.related_type === "campaign") {
    const c = await first<any>(env.DB, "SELECT status, spent_millipaise, budget_cap_millipaise FROM campaigns WHERE id = ?", p.campaign_id);
    if (!c || c.status === "cancelled") return { cancel: "campaign_cancelled" };
    if (c.status === "paused") return { deferTo: addMinutes(nowIso(), 10) };
    if (c.spent_millipaise + ((s.messaging.rates_millipaise as any).marketing ?? 0) > c.budget_cap_millipaise) return { cancel: "budget_cap_reached" };
  }
  // Marketing and reminders respect the IST send window; order updates/OTP go immediately.
  if (["reminder", "campaign"].includes(job.related_type)) {
    const now = nowIso();
    const next = nextSendWindow(now, s.messaging.send_window_start_hour, s.messaging.send_window_end_hour);
    if (next > now) return { deferTo: next };
  }
  return {};
}

function relatedStatusStmts(db: Db, job: any, p: any, status: "sent" | "failed" | "skipped", error: string | null, providerId: string | null) {
  const now = nowIso();
  const out: DbStatement[] = [];
  if (job.related_type === "reminder") {
    const rs = status === "sent" ? "sent" : status === "failed" ? "failed" : "skipped";
    out.push(stmt(db, `UPDATE reminders SET status = ?, sent_at = CASE WHEN ? = 'sent' THEN ? ELSE sent_at END, last_error = ?, status_reason = COALESCE(?, status_reason),
                       message_id = (SELECT id FROM messages WHERE provider_message_id = ?), attempts = attempts + 1, updated_at = ? WHERE id = ?`,
      rs, rs, now, error, status === "skipped" ? error : null, providerId, now, job.related_id));
  }
  if (p.campaign_recipient_id) {
    out.push(stmt(db, `UPDATE campaign_recipients SET status = ?, error = ?, skip_reason = CASE WHEN ? = 'skipped' THEN ? ELSE skip_reason END,
                       message_id = (SELECT id FROM messages WHERE provider_message_id = ?), updated_at = ? WHERE id = ?`,
      status, error, status, error, providerId, now, p.campaign_recipient_id));
  }
  return out;
}

async function ensureConversation(db: Db, phone: string, customerId: number | null): Promise<number> {
  const now = nowIso();
  await run(db, "INSERT INTO whatsapp_conversations (phone_e164, customer_id, created_at) VALUES (?,?,?) ON CONFLICT(phone_e164) DO UPDATE SET customer_id = COALESCE(whatsapp_conversations.customer_id, excluded.customer_id)", phone, customerId, now);
  const c = await first<{ id: number }>(db, "SELECT id FROM whatsapp_conversations WHERE phone_e164 = ?", phone);
  return c!.id;
}

// ── Inbound webhook handling ──
const STOP_ALL = /^\s*(stop|unsubscribe|stop all|band karo|बंद)\s*$/i;
const STOP_PROMO = /^\s*stop\s+(promo|promos|promotions|offers|marketing)\s*$/i;
const STOP_REMIND = /^\s*stop\s+(reminder|reminders)\s*$/i;

const START = /^\s*(start|subscribe)\s*$/i;

export type ConsentKeyword = "stop_promo" | "stop_reminders" | "stop_all" | "start";
/** Classify an inbound WhatsApp message as an opt-out/opt-in keyword (exact-match only, to avoid false opt-outs). */
export function classifyKeyword(text: string): ConsentKeyword | null {
  if (STOP_PROMO.test(text)) return "stop_promo";
  if (STOP_REMIND.test(text)) return "stop_reminders";
  if (STOP_ALL.test(text)) return "stop_all";
  if (START.test(text)) return "start";
  return null;
}

export async function handleWebhookEvent(env: Env, ev: import("./whatsapp").WebhookEvent) {
  const db = env.DB;
  if (ev.type === "status") {
    const rank: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };
    const m = await first<any>(db, "SELECT id, status, related_type, related_id FROM messages WHERE provider_message_id = ?", ev.messageId);
    if (!m) return "unknown_message";
    if ((rank[ev.status] ?? 0) <= (rank[m.status] ?? 0) && ev.status !== "failed") return "stale";
    await batch(db, [
      stmt(db, "UPDATE messages SET status = ?, error = COALESCE(?, error), updated_at = ? WHERE id = ?", ev.status, ev.error ?? null, nowIso(), m.id),
      ...(m.related_type === "campaign" ? [stmt(db, "UPDATE campaign_recipients SET status = ?, error = COALESCE(?, error), updated_at = ? WHERE message_id = ?", ev.status, ev.error ?? null, nowIso(), m.id)] : []),
      ...(m.related_type === "reminder" && ev.status === "failed" ? [stmt(db, "UPDATE reminders SET status = 'failed', last_error = ? WHERE id = ?", ev.error ?? "failed", m.related_id)] : []),
    ]);
    return "status_updated";
  }
  // Inbound message: opens the 24h customer service window.
  const customer = await first<{ id: number; name: string }>(db, "SELECT id, name FROM customers WHERE phone_e164 = ? AND status = 'active'", ev.phone);
  const conv = await ensureConversation(db, ev.phone, customer?.id ?? null);
  const now = nowIso();
  const stmts: DbStatement[] = [
    stmt(db, `INSERT INTO messages (conversation_id, customer_id, phone_e164, direction, kind, category, body, provider_message_id, status, related_type, created_at, updated_at)
              VALUES (?,?,?, 'inbound', 'text', 'service', ?, ?, 'received', 'manual', ?, ?)
              ON CONFLICT DO NOTHING`, conv, customer?.id ?? null, ev.phone, ev.text.slice(0, 4096), ev.messageId, ev.timestamp, now),
    stmt(db, "UPDATE whatsapp_conversations SET last_inbound_at = ?, last_message_at = ?, last_message_preview = ?, unread_count = unread_count + 1 WHERE id = ?", ev.timestamp, ev.timestamp, ev.text.slice(0, 120), conv),
  ];
  let reply: string | null = null;
  if (customer) {
    const ctx = { ...systemCtx(env, "webhook"), actor: { type: "customer" as const, id: String(customer.id), label: `customer:${customer.id} (WhatsApp)` } };
    const evidence = `Inbound WhatsApp message ${ev.messageId}: "${ev.text.slice(0, 40)}"`;
    const kw = classifyKeyword(ev.text);
    if (kw === "stop_promo") {
      stmts.push(...(await recordConsent(ctx, customer.id, { marketing: false }, "whatsapp_keyword", evidence)));
      reply = "You won't receive offers from us any more. Order updates and refill reminders are unchanged. Manage everything here: ";
    } else if (kw === "stop_reminders") {
      stmts.push(...(await recordConsent(ctx, customer.id, { reminders: false }, "whatsapp_keyword", evidence)));
      reply = "Refill reminders are turned off. Manage your preferences here: ";
    } else if (kw === "stop_all") {
      stmts.push(...(await recordConsent(ctx, customer.id, { marketing: false, reminders: false, order_updates: false }, "whatsapp_keyword", evidence)));
      reply = "You've been unsubscribed from all WhatsApp messages. You can still check orders on our website. To change this: ";
    } else if (kw === "start") {
      // Affirmative, customer-initiated consent for order updates only; marketing needs the preference page.
      stmts.push(...(await recordConsent(ctx, customer.id, { order_updates: true }, "whatsapp_keyword", evidence)));
      reply = "Order updates are back on. To also get refill reminders or offers, choose here: ";
    }
    if (reply) reply += await preferenceLink(env, customer.id);
  }
  await batch(db, stmts);
  if (reply) {
    // A reply to the customer's own message is inside the service window.
    const out = await whatsapp(env).sendReply(ev.phone, reply);
    if (out.ok) {
      await run(db, `INSERT INTO messages (conversation_id, customer_id, phone_e164, direction, kind, category, body, provider_message_id, status, related_type, created_at, updated_at)
                     VALUES (?,?,?, 'outbound', 'text', 'service', ?, ?, 'sent', 'manual', ?, ?)`, conv, customer?.id ?? null, ev.phone, reply, out.providerMessageId, nowIso(), nowIso());
    }
  }
  return reply ? "keyword_processed" : "inbound_stored";
}

// ── Inbox (admin) ──
export async function listConversations(ctx: Ctx, input: { unread_only?: boolean; q?: string; page?: number; limit?: number }) {
  requirePerm(ctx, "messages:read");
  const p = paging(input);
  const rows = await all<any>(
    ctx.db,
    `SELECT w.*, c.name AS customer_name FROM whatsapp_conversations w LEFT JOIN customers c ON c.id = w.customer_id
     WHERE 1=1 ${input.unread_only ? "AND w.unread_count > 0" : ""} ${input.q ? `AND (c.name LIKE ? ${LIKE_ESC} OR w.phone_e164 LIKE ? ${LIKE_ESC})` : ""}
     ORDER BY w.last_message_at DESC LIMIT ? OFFSET ?`,
    ...(input.q ? [`%${likeText(input.q)}%`, `%${input.q.replace(/\D/g, "") || likeText(input.q)}%`] : []), p.limit + 1, p.offset,
  );
  const pii = ctx.perms.has("customers:pii");
  return pageResult(rows.map((r) => ({ ...r, phone_e164: pii ? r.phone_e164 : maskPhone(r.phone_e164), window_open: isWindowOpen(r.last_inbound_at) })), p);
}

export function isWindowOpen(lastInbound: string | null) {
  return !!lastInbound && Date.now() - Date.parse(lastInbound) < 24 * 3600 * 1000;
}

export async function getConversation(ctx: Ctx, input: { conversation_id?: number; customer_id?: number; mark_read?: boolean }) {
  requirePerm(ctx, "messages:read");
  const conv = input.conversation_id
    ? await first<any>(ctx.db, "SELECT * FROM whatsapp_conversations WHERE id = ?", input.conversation_id)
    : await first<any>(ctx.db, "SELECT * FROM whatsapp_conversations WHERE customer_id = ?", input.customer_id ?? 0);
  assert(conv, notFound("Conversation"));
  const messages = await all(ctx.db, "SELECT id, direction, kind, template_name, category, body, status, error, related_type, related_id, created_at FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 100", conv.id);
  if (input.mark_read !== false && conv.unread_count) await run(ctx.db, "UPDATE whatsapp_conversations SET unread_count = 0 WHERE id = ?", conv.id);
  const customer = conv.customer_id ? await first(ctx.db, "SELECT id, name FROM customers WHERE id = ?", conv.customer_id) : null;
  return {
    ...conv,
    phone_e164: ctx.perms.has("customers:pii") ? conv.phone_e164 : maskPhone(conv.phone_e164),
    customer,
    window_open: isWindowOpen(conv.last_inbound_at),
    window_closes_at: conv.last_inbound_at ? new Date(Date.parse(conv.last_inbound_at) + 86400000).toISOString() : null,
    messages: messages.reverse(),
  };
}

export const ReplyInput = z.object({
  conversation_id: z.number().int(),
  text: z.string().trim().min(1).max(2000),
});

const MEDICINE_WORDS = /\b(tablet|tablets|syrup|injection|dose|dosage|deworm\w*|antibiotic\w*|medicine|medicines|drug|drugs|prescription|mg)\b/i;

/** Free-form reply: only inside the 24h service window opened by the customer's own message. */
export async function sendPermittedReply(ctx: Ctx, input: z.infer<typeof ReplyInput>) {
  requirePerm(ctx, "messages:send");
  const conv = await first<any>(ctx.db, "SELECT * FROM whatsapp_conversations WHERE id = ?", input.conversation_id);
  assert(conv, notFound("Conversation"));
  if (!isWindowOpen(conv.last_inbound_at)) {
    throw blocked("The 24-hour customer service window is closed. Only approved templates can be sent now (customer must message first for free-form replies).");
  }
  const s = await getSettings(ctx.db);
  if (ctx.source === "mcp" && MEDICINE_WORDS.test(input.text) && !s.compliance.medicine_whatsapp_cleared) {
    throw blocked("AI clients may not send medicine-related content over WhatsApp. A staff member must reply from the admin inbox.");
  }
  const out = await whatsapp(ctx.env).sendReply(conv.phone_e164, input.text);
  const now = nowIso();
  if (!out.ok) {
    await audit(ctx, { action: "whatsapp.reply", resourceType: "conversation", resourceId: conv.id, outcome: "error", detail: out.error });
    throw new AppError("PROVIDER_ERROR", `WhatsApp send failed: ${out.error}`);
  }
  await batch(ctx.db, [
    stmt(ctx.db, `INSERT INTO messages (conversation_id, customer_id, phone_e164, direction, kind, category, body, provider_message_id, status, related_type, created_at, updated_at)
                  VALUES (?,?,?, 'outbound', 'text', 'service', ?, ?, 'sent', 'manual', ?, ?)`, conv.id, conv.customer_id, conv.phone_e164, input.text, out.providerMessageId, now, now),
    stmt(ctx.db, "UPDATE whatsapp_conversations SET last_message_at = ?, last_message_preview = ?, unread_count = 0 WHERE id = ?", now, input.text.slice(0, 120), conv.id),
    auditStmt(ctx, { action: "whatsapp.reply", resourceType: "conversation", resourceId: conv.id, after: { length: input.text.length } }),
  ]);
  return { sent: true, provider_message_id: out.providerMessageId };
}

// ── OTP (authentication template) ──
export async function sendOtp(env: Env, phone: string, code: string) {
  const tpl = await templateFor(env.DB, "otp");
  if (!tpl) {
    if (env.ENVIRONMENT !== "production") {
      console.log(`[otp:dev] ${phone} → ${code}`);
      return { ok: true as const, dev: true };
    }
    throw new AppError("NOT_CONFIGURED", "WhatsApp OTP template is not configured");
  }
  const out = await whatsapp(env).sendTemplate(phone, tpl.name, tpl.language, [code], { otp: true });
  if (!out.ok) throw new AppError("PROVIDER_ERROR", "Could not send the code on WhatsApp. Please try again shortly.");
  const customer = await first<{ id: number }>(env.DB, "SELECT id FROM customers WHERE phone_e164 = ? AND status = 'active'", phone);
  const conv = await ensureConversation(env.DB, phone, customer?.id ?? null);
  await run(env.DB, "UPDATE whatsapp_conversations SET last_message_at = ?, last_message_preview = ? WHERE id = ?", nowIso(), "Verification code sent", conv);
  const s = await getSettings(env.DB);
  await run(env.DB, `INSERT INTO messages (conversation_id, customer_id, phone_e164, direction, kind, template_name, category, body, provider_message_id, status, est_cost_millipaise, related_type, created_at, updated_at)
                     VALUES (?,?,?, 'outbound', 'template', ?, 'authentication', 'Verification code', ?, 'sent', ?, 'otp', ?, ?)`, conv, customer?.id ?? null, phone, tpl.name, out.providerMessageId, s.messaging.rates_millipaise.authentication, nowIso(), nowIso());
  return { ok: true as const, dev: false };
}

// ── Message spend ──
export async function messageSpend(ctx: Ctx, input: { from?: string; to?: string }) {
  requirePerm(ctx, "reports:read");
  const from = input.from ?? new Date(Date.now() - 30 * 86400000).toISOString();
  const to = input.to ?? nowIso();
  const rows = await all(
    ctx.db,
    `SELECT category, related_type, COUNT(*) AS messages, SUM(est_cost_millipaise) AS est_cost_millipaise,
            SUM(CASE WHEN status IN ('delivered','read') THEN 1 ELSE 0 END) AS delivered, SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
     FROM messages WHERE direction = 'outbound' AND created_at >= ? AND created_at < ? GROUP BY category, related_type`,
    from, to,
  );
  const total = (rows as any[]).reduce((s, r) => s + (r.est_cost_millipaise ?? 0), 0);
  return { from, to, rows, total_est_cost_paise: Math.round(total / 1000), note: "Estimates from configured indicative rates; Meta's invoice is authoritative." };
}

export async function listOutbox(ctx: Ctx, input: { status?: string; page?: number; limit?: number }) {
  requirePerm(ctx, "messages:read");
  const p = paging(input);
  const rows = await all<any>(ctx.db, `SELECT id, kind, status, attempts, run_after, last_error, related_type, related_id, dedupe_key, created_at, updated_at FROM outbox_jobs ${input.status ? "WHERE status = ?" : ""} ORDER BY id DESC LIMIT ? OFFSET ?`, ...(input.status ? [input.status] : []), p.limit + 1, p.offset);
  return pageResult(rows, p);
}

/** Retry only jobs that definitely did not send. Ambiguous jobs need a human to check the inbox first. */
export async function retryOutboxJob(ctx: Ctx, id: number, opts: { confirm_not_delivered?: boolean } = {}) {
  requirePerm(ctx, "messages:send");
  const job = await first<any>(ctx.db, "SELECT * FROM outbox_jobs WHERE id = ?", id);
  assert(job, notFound("Job"));
  if (job.status === "ambiguous" && !opts.confirm_not_delivered) throw invalid("This send may have been delivered. Check the customer's conversation, then retry with confirm_not_delivered=true.");
  if (!["failed", "dead", "ambiguous"].includes(job.status)) throw invalid(`Job is ${job.status}`);
  await batch(ctx.db, [
    stmt(ctx.db, "UPDATE outbox_jobs SET status = 'pending', attempts = 0, run_after = ?, last_error = NULL, updated_at = ? WHERE id = ?", nowIso(), nowIso(), id),
    ...(job.related_type === "reminder" ? [stmt(ctx.db, "UPDATE reminders SET status = 'queued', last_error = NULL WHERE id = ? AND status = 'failed'", job.related_id)] : []),
    auditStmt(ctx, { action: "outbox.retry", resourceType: "outbox_job", resourceId: id, before: { status: job.status } }),
  ]);
  return { id, status: "pending" };
}
