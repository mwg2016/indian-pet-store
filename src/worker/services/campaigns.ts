import { z } from "zod";
import type { Env } from "../env";
import { all, assert, auditStmt, batch, type Ctx, first, paging, pageResult, parseJson, requirePerm, run, stmt } from "../lib/context";
import { jsonValues } from "../lib/variants";
import { AppError, blocked, invalid, notFound } from "../lib/errors";
import { maskPhone, normalizePhone } from "../lib/phone";
import { addDaysIso, nowIso } from "../lib/time";
import { claimApproval, createApproval, finishApproval } from "./approvals";
import { MARKETING_OK, type Segment, SegmentFilter, segmentWhere } from "./customers";
import { preferenceLink, prepareSend, renderPreview } from "./messaging";
import { getSettings } from "./settings";
import { whatsapp } from "./whatsapp";
import type { Db, DbStatement } from "../lib/db";

export const CampaignDraftInput = z.object({
  id: z.number().int().optional().describe("Omit to create a new draft"),
  name: z.string().trim().min(3).max(100),
  template_id: z.number().int(),
  audience: SegmentFilter.optional(),
  segment_id: z.number().int().optional().describe("Use a saved segment instead of an inline audience"),
  variables: z.record(z.string(), z.string().max(200)).default({}).describe("Static template values, e.g. {offer: '10% off dog food'}. 'name' and 'link' are filled per recipient."),
  featured_product_ids: z.array(z.number().int()).max(20).default([]),
  recipient_cap: z.number().int().min(1).max(5000).default(500),
  budget_cap_paise: z.number().int().min(100).max(10_000_000).default(50_000).describe("Hard spend cap (estimated) in paise"),
  scheduled_at: z.string().datetime().optional().nullable(),
});

async function resolveAudience(db: Db, c: { audience: string }): Promise<Segment> {
  const a = parseJson<any>(c.audience, {});
  if (a.segment_id) {
    const s = await first<{ filter_json: string }>(db, "SELECT filter_json FROM saved_segments WHERE id = ?", a.segment_id);
    if (!s) throw notFound("Saved segment");
    return parseJson(s.filter_json, {});
  }
  return a;
}

/** Eligible = in segment, active, marketing consent granted now, one row per phone. */
function eligibleSql(db: Db, seg: Segment) {
  const w = segmentWhere(db, { ...seg, consent: undefined });
  return {
    sql: `FROM customers c WHERE ${w.sql} AND ${MARKETING_OK(db)}`,
    all: `FROM customers c WHERE ${w.sql}`,
    params: w.params,
  };
}

async function policyCheck(db: Db, templateId: number, featured: number[]) {
  const tpl = await first<any>(db, "SELECT * FROM message_templates WHERE id = ?", templateId);
  assert(tpl, notFound("Template"));
  if (tpl.status !== "approved") throw blocked("Only templates approved by Meta can be used");
  if (tpl.category !== "marketing" || tpl.purpose !== "marketing") throw blocked("Campaigns must use an approved marketing template");
  if (featured.length) {
    const reg = await all<any>(db, `SELECT name FROM products WHERE id IN (${featured.map(() => "?").join(",")}) AND medicine_class != 'ordinary'`, ...featured);
    if (reg.length) throw blocked(`WhatsApp policy: campaigns cannot promote medicine/healthcare products (${reg.map((r) => r.name).join(", ")})`);
  }
  if (tpl.medicine_cleared === 0 && /\b(medicine|tablet|syrup|deworm|antibiotic|injection|drug)/i.test(tpl.body_preview)) {
    throw blocked("This template mentions medicine and is not cleared for WhatsApp marketing");
  }
  return tpl;
}

export async function draftCampaign(ctx: Ctx, input: z.infer<typeof CampaignDraftInput>) {
  requirePerm(ctx, "campaigns:write");
  if (!input.audience && !input.segment_id) throw invalid("Choose an audience (filters or a saved segment)");
  await policyCheck(ctx.db, input.template_id, input.featured_product_ids);
  const audience = JSON.stringify(input.segment_id ? { segment_id: input.segment_id } : input.audience);
  const now = nowIso();
  let id = input.id;
  if (id) {
    const c = await first<any>(ctx.db, "SELECT status FROM campaigns WHERE id = ?", id);
    assert(c, notFound("Campaign"));
    if (c.status !== "draft") throw invalid("Only drafts can be edited");
    await run(ctx.db, "UPDATE campaigns SET name=?, template_id=?, audience=?, variables=?, featured_product_ids=?, recipient_cap=?, budget_cap_millipaise=?, scheduled_at=?, estimated_recipients=NULL, updated_at=? WHERE id=?",
      input.name, input.template_id, audience, JSON.stringify(input.variables), JSON.stringify(input.featured_product_ids), input.recipient_cap, input.budget_cap_paise * 1000, input.scheduled_at ?? null, now, id);
  } else {
    const r = await run(ctx.db, `INSERT INTO campaigns (name, status, template_id, audience, variables, featured_product_ids, recipient_cap, budget_cap_millipaise, scheduled_at, created_by, created_at, updated_at)
                                 VALUES (?, 'draft', ?,?,?,?,?,?,?,?,?,?)`,
      input.name, input.template_id, audience, JSON.stringify(input.variables), JSON.stringify(input.featured_product_ids), input.recipient_cap, input.budget_cap_paise * 1000, input.scheduled_at ?? null, ctx.actor.label, now, now);
    id = r.meta.last_row_id as number;
  }
  await batch(ctx.db, [auditStmt(ctx, { action: input.id ? "campaign.update" : "campaign.draft", resourceType: "campaign", resourceId: id, after: input })]);
  return getCampaign(ctx, id);
}

export async function getCampaign(ctx: Ctx, id: number) {
  requirePerm(ctx, "campaigns:read");
  const c = await first<any>(ctx.db, "SELECT c.*, t.name AS template_name, t.body_preview, t.variables AS template_variables FROM campaigns c JOIN message_templates t ON t.id = c.template_id WHERE c.id = ?", id);
  assert(c, notFound("Campaign"));
  return { ...c, audience: parseJson(c.audience, {}), variables: parseJson(c.variables, {}), featured_product_ids: parseJson(c.featured_product_ids, []), template_variables: parseJson(c.template_variables, []), budget_cap_paise: Math.round(c.budget_cap_millipaise / 1000), spent_paise: Math.round(c.spent_millipaise / 1000) };
}

export async function listCampaigns(ctx: Ctx, input: { status?: string; page?: number; limit?: number }) {
  requirePerm(ctx, "campaigns:read");
  const p = paging(input);
  const rows = await all(ctx.db, `SELECT c.id, c.name, c.status, c.estimated_recipients, c.suppressed_count, c.estimated_cost_millipaise, c.spent_millipaise, c.scheduled_at, c.started_at, c.completed_at, c.created_by, c.created_at, t.name AS template_name,
      (SELECT COUNT(*) FROM campaign_recipients r WHERE r.campaign_id = c.id AND r.status IN ('sent','delivered','read')) AS sent_count
    FROM campaigns c JOIN message_templates t ON t.id = c.template_id ${input.status ? "WHERE c.status = ?" : ""} ORDER BY c.id DESC LIMIT ? OFFSET ?`, ...(input.status ? [input.status] : []), p.limit + 1, p.offset);
  return pageResult(rows, p);
}

/** Preview: audience, suppressed count, estimated cost, sample, policy checks → approval token. */
export async function previewCampaign(ctx: Ctx, id: number) {
  requirePerm(ctx, "campaigns:write");
  const c = await getCampaign(ctx, id);
  if (c.status !== "draft") throw invalid(`Campaign is ${c.status}`);
  const tpl = await policyCheck(ctx.db, c.template_id, c.featured_product_ids);
  const seg = await resolveAudience(ctx.db, { audience: JSON.stringify(c.audience) });
  const q = eligibleSql(ctx.db, seg);
  const [matching, eligible, sample] = await Promise.all([
    first<{ n: number }>(ctx.db, `SELECT COUNT(*) AS n ${q.all}`, ...q.params),
    first<{ n: number }>(ctx.db, `SELECT COUNT(DISTINCT c.phone_e164) AS n ${q.sql}`, ...q.params),
    all<any>(ctx.db, `SELECT c.name, c.phone_e164 ${q.sql} ORDER BY c.id LIMIT 5`, ...q.params),
  ]);
  const s = await getSettings(ctx.db);
  const recipients = Math.min(eligible?.n ?? 0, c.recipient_cap);
  const rate = s.messaging.rates_millipaise.marketing;
  const estCost = recipients * rate;
  if (recipients === 0) throw invalid("No eligible recipients (only customers who opted in to offers can receive campaigns)");
  if (estCost > c.budget_cap_millipaise) throw invalid(`Estimated cost ₹${(estCost / 100000).toFixed(2)} exceeds the budget cap ₹${(c.budget_cap_millipaise / 100000).toFixed(2)}. Lower the recipient cap or raise the budget.`);
  const vars: string[] = parseJson(tpl.variables, []);
  const preview = renderPreview(tpl.body_preview, vars, { ...c.variables, name: sample[0]?.name?.split(" ")[0] ?? "Customer", link: `${ctx.env.PUBLIC_BASE_URL}/preferences` });
  await run(ctx.db, "UPDATE campaigns SET estimated_recipients = ?, suppressed_count = ?, estimated_cost_millipaise = ?, updated_at = ? WHERE id = ?", recipients, (matching?.n ?? 0) - (eligible?.n ?? 0), estCost, nowIso(), id);
  const payload = { campaign_id: id, template_id: c.template_id, audience: c.audience, variables: c.variables, recipients, recipient_cap: c.recipient_cap, budget_cap_millipaise: c.budget_cap_millipaise, estimated_cost_millipaise: estCost };
  const summary = `Send campaign "${c.name}" (template ${tpl.name}) to ${recipients} opted-in customers; estimated cost ₹${(estCost / 100000).toFixed(2)} (cap ₹${(c.budget_cap_millipaise / 100000).toFixed(2)})`;
  const approval = await createApproval(ctx, { action: "campaign_send", resourceType: "campaign", resourceId: id, payload, summary, ttlMinutes: 24 * 60 });
  return {
    campaign_id: id,
    matching_customers: matching?.n ?? 0,
    eligible_recipients: eligible?.n ?? 0,
    suppressed_no_consent: (matching?.n ?? 0) - (eligible?.n ?? 0),
    will_send_to: recipients,
    capped: (eligible?.n ?? 0) > c.recipient_cap,
    estimated_cost_paise: Math.round(estCost / 1000),
    message_preview: preview,
    sample_recipients: sample.map((r) => ({ name: r.name, phone: maskPhone(r.phone_e164) })),
    summary,
    ...approval,
  };
}

export async function testCampaign(ctx: Ctx, id: number, phone?: string) {
  requirePerm(ctx, "campaigns:write");
  const c = await getCampaign(ctx, id);
  const tpl = await policyCheck(ctx.db, c.template_id, c.featured_product_ids);
  const s = await getSettings(ctx.db);
  const to = normalizePhone(phone ?? s.store.whatsapp_number);
  if (!to) throw invalid("Give a valid test number (defaults to the store's WhatsApp number)");
  const storeNumber = normalizePhone(s.store.whatsapp_number);
  const staff = await first(ctx.db, `SELECT 1 FROM customers c WHERE c.phone_e164 = ? AND EXISTS (SELECT 1 FROM ${jsonValues(ctx.db, "c.tags", "t")} WHERE lower(t.value) = 'staff')`, to);
  if (to !== storeNumber && !staff) throw blocked("Test messages go only to the store's own number or customers tagged 'staff'");
  const vars: string[] = parseJson(tpl.variables, []);
  const values = { ...c.variables, name: "Test", link: `${ctx.env.PUBLIC_BASE_URL}/preferences` };
  const out = await whatsapp(ctx.env).sendTemplate(to, tpl.name, tpl.language, vars.map((v) => values[v] ?? ""));
  await batch(ctx.db, [auditStmt(ctx, { action: "campaign.test", resourceType: "campaign", resourceId: id, outcome: out.ok ? "success" : "error", detail: out.ok ? undefined : out.error })]);
  if (!out.ok) throw new AppError("PROVIDER_ERROR", out.error);
  return { sent_to: maskPhone(to), preview: renderPreview(tpl.body_preview, vars, values) };
}

/** Confirm (after human approval): materialize recipients and schedule. Sending is done in bounded cron batches. */
export async function confirmCampaign(ctx: Ctx, input: { approval_token?: string; approval_id?: number }) {
  const s = await getSettings(ctx.db);
  const claim = await claimApproval(ctx, { token: input.approval_token, id: input.approval_id }, "campaign_send", { mcpConfirmMode: s.messaging.mcp_confirm_mode });
  if (claim.alreadyExecuted) return { already_executed: true, result: claim.result };
  const p = claim.payload;
  try {
    const c = await first<any>(ctx.db, "SELECT * FROM campaigns WHERE id = ?", p.campaign_id);
    assert(c, notFound("Campaign"));
    if (c.status !== "draft") throw invalid(`Campaign is ${c.status}`);
    if (c.template_id !== p.template_id || JSON.stringify(parseJson(c.audience, {})) !== JSON.stringify(p.audience) || JSON.stringify(parseJson(c.variables, {})) !== JSON.stringify(p.variables)) {
      throw invalid("The campaign changed after it was previewed; preview again");
    }
    await policyCheck(ctx.db, c.template_id, parseJson(c.featured_product_ids, []));
    const seg = await resolveAudience(ctx.db, c);
    const q = eligibleSql(ctx.db, seg);
    const now = nowIso();
    const ins = await run(
      ctx.db,
      `INSERT INTO campaign_recipients (campaign_id, customer_id, phone_e164, status, created_at, updated_at)
       SELECT ?, c.id, c.phone_e164, 'pending', ?, ? ${q.sql} ORDER BY c.id LIMIT ?
       ON CONFLICT DO NOTHING`,
      c.id, now, now, ...q.params, Math.min(p.recipients, c.recipient_cap),
    );
    const status = c.scheduled_at && c.scheduled_at > now ? "scheduled" : "sending";
    await batch(ctx.db, [
      stmt(ctx.db, "UPDATE campaigns SET status = ?, approval_id = ?, confirmed_by = ?, confirmed_at = ?, started_at = CASE WHEN ? = 'sending' THEN ? ELSE NULL END, updated_at = ? WHERE id = ?",
        status, claim.row.id, claim.row.decided_by ?? ctx.actor.label, now, status, now, now, c.id),
      auditStmt(ctx, { action: "campaign.confirm", resourceType: "campaign", resourceId: c.id, after: { recipients: ins.meta.changes, approval_id: claim.row.id, status } }),
    ]);
    const result = { campaign_id: c.id, status, recipients: ins.meta.changes };
    await finishApproval(ctx, claim.row.id, true, result);
    return { already_executed: false, result };
  } catch (e) {
    await finishApproval(ctx, claim.row.id, false, { error: (e as Error).message });
    throw e;
  }
}

export async function setCampaignState(ctx: Ctx, id: number, action: "pause" | "resume" | "cancel") {
  requirePerm(ctx, action === "resume" ? "campaigns:confirm" : "campaigns:write");
  const c = await first<any>(ctx.db, "SELECT status FROM campaigns WHERE id = ?", id);
  assert(c, notFound("Campaign"));
  const allowed = { pause: ["sending", "scheduled"], resume: ["paused"], cancel: ["draft", "scheduled", "sending", "paused"] }[action];
  if (!allowed.includes(c.status)) throw invalid(`Cannot ${action} a ${c.status} campaign`);
  const next = action === "pause" ? "paused" : action === "resume" ? "sending" : "cancelled";
  const now = nowIso();
  await batch(ctx.db, [
    stmt(ctx.db, "UPDATE campaigns SET status = ?, completed_at = CASE WHEN ? = 'cancelled' THEN ? ELSE completed_at END, updated_at = ? WHERE id = ?", next, next, now, now, id),
    ...(action === "cancel"
      ? [
          stmt(ctx.db, "UPDATE campaign_recipients SET status = 'skipped', skip_reason = 'campaign_cancelled', updated_at = ? WHERE campaign_id = ? AND status IN ('pending','queued')", now, id),
          stmt(ctx.db, "UPDATE outbox_jobs SET status = 'cancelled', last_error = 'campaign_cancelled', updated_at = ? WHERE related_type = 'campaign' AND related_id = ? AND status = 'pending'", now, id),
        ]
      : []),
    auditStmt(ctx, { action: `campaign.${action}`, resourceType: "campaign", resourceId: id, before: { status: c.status }, after: { status: next } }),
  ]);
  return getCampaign(ctx, id);
}

/** Cron: start scheduled campaigns and enqueue the next bounded batch of recipients. */
export async function processCampaigns(env: Env, batchSize = 40) {
  const db = env.DB;
  const now = nowIso();
  await run(db, "UPDATE campaigns SET status = 'sending', started_at = ?, updated_at = ? WHERE status = 'scheduled' AND scheduled_at <= ?", now, now, now);
  const active = await all<any>(db, "SELECT * FROM campaigns WHERE status = 'sending' ORDER BY id LIMIT 3");
  let enqueued = 0;
  for (const c of active) {
    const tpl = await first<any>(db, "SELECT * FROM message_templates WHERE id = ?", c.template_id);
    if (!tpl || tpl.status !== "approved") {
      await run(db, "UPDATE campaigns SET status = 'paused', updated_at = ? WHERE id = ?", now, c.id);
      continue;
    }
    const recips = await all<any>(db, "SELECT r.*, cu.name FROM campaign_recipients r JOIN customers cu ON cu.id = r.customer_id WHERE r.campaign_id = ? AND r.status = 'pending' ORDER BY r.id LIMIT ?", c.id, batchSize);
    if (!recips.length) {
      const open = await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM outbox_jobs WHERE related_type = 'campaign' AND related_id = ? AND status IN ('pending','leased')", c.id);
      if (!open?.n) await run(db, "UPDATE campaigns SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ?", now, now, c.id);
      continue;
    }
    const vars = parseJson<Record<string, string>>(c.variables, {});
    const stmts: DbStatement[] = [];
    for (const r of recips) {
      // prepareSend re-checks marketing consent at enqueue; the outbox re-checks again at send.
      const prep = await prepareSend(db, {
        customerId: r.customer_id,
        phone: r.phone_e164,
        purpose: "marketing",
        templateName: tpl.name,
        values: { ...vars, name: String(r.name).split(" ")[0], link: await preferenceLink(env, r.customer_id) },
        relatedType: "campaign",
        relatedId: c.id,
        dedupeKey: `campaign:${c.id}:${r.phone_e164}`,
        campaignRecipientId: r.id,
      });
      if (prep.stmt) {
        stmts.push(prep.stmt, stmt(db, "UPDATE campaign_recipients SET status = 'queued', updated_at = ? WHERE id = ?", now, r.id));
        enqueued++;
      } else {
        stmts.push(stmt(db, "UPDATE campaign_recipients SET status = 'skipped', skip_reason = ?, updated_at = ? WHERE id = ?", prep.skipped ?? "not_sendable", now, r.id));
      }
    }
    await batch(db, stmts);
  }
  return { active: active.length, enqueued };
}

export async function campaignReport(ctx: Ctx, id: number, opts: { include_recipients?: boolean } = {}) {
  requirePerm(ctx, "campaigns:read");
  const c = await getCampaign(ctx, id);
  const attributionDays = 7;
  const [byStatus, optOuts, replies, attributed] = await Promise.all([
    all(ctx.db, "SELECT status, COUNT(*) AS n FROM campaign_recipients WHERE campaign_id = ? GROUP BY status", id),
    c.started_at
      ? first<{ n: number }>(ctx.db, `SELECT COUNT(DISTINCT e.customer_id) AS n FROM consent_events e JOIN campaign_recipients r ON r.customer_id = e.customer_id AND r.campaign_id = ?
                                     WHERE e.category = 'marketing' AND e.granted = 0 AND e.created_at >= ?`, id, c.started_at)
      : Promise.resolve({ n: 0 }),
    // Recipients who wrote back after receiving the campaign.
    c.started_at
      ? first<{ n: number }>(ctx.db, `SELECT COUNT(DISTINCT r.customer_id) AS n FROM campaign_recipients r
                                     JOIN messages m ON m.phone_e164 = r.phone_e164 AND m.direction = 'inbound' AND m.created_at >= ?
                                     WHERE r.campaign_id = ? AND r.status IN ('sent','delivered','read')`, c.started_at, id)
      : Promise.resolve({ n: 0 }),
    // Orders placed by recipients within N days of their message (last-touch, indicative only).
    c.started_at
      ? first<{ orders: number; revenue: number }>(ctx.db, `SELECT COUNT(DISTINCT o.id) AS orders, COALESCE(SUM(o.total_paise), 0) AS revenue FROM campaign_recipients r
                                     JOIN orders o ON o.customer_id = r.customer_id AND o.placed_at >= ? AND o.placed_at < ?
                                     WHERE r.campaign_id = ? AND r.status IN ('sent','delivered','read') AND o.status NOT IN ('cancelled')`,
          c.started_at, addDaysIso(c.completed_at ?? nowIso(), attributionDays), id)
      : Promise.resolve({ orders: 0, revenue: 0 }),
  ]);
  const counts = Object.fromEntries((byStatus as any[]).map((r) => [r.status, r.n]));
  const recipients = opts.include_recipients
    ? (await all<any>(ctx.db, "SELECT r.customer_id, cu.name, r.phone_e164, r.status, r.skip_reason, r.error, r.updated_at FROM campaign_recipients r JOIN customers cu ON cu.id = r.customer_id WHERE r.campaign_id = ? ORDER BY r.id LIMIT 5000", id))
        .map((r) => ({ ...r, phone_e164: ctx.perms.has("customers:pii") ? r.phone_e164 : maskPhone(r.phone_e164) }))
    : undefined;
  return {
    campaign: { id: c.id, name: c.name, status: c.status, template: c.template_name, started_at: c.started_at, completed_at: c.completed_at },
    queued: (counts.pending ?? 0) + (counts.queued ?? 0),
    sent: (counts.sent ?? 0) + (counts.delivered ?? 0) + (counts.read ?? 0),
    delivered: (counts.delivered ?? 0) + (counts.read ?? 0),
    read: counts.read ?? 0,
    failed: counts.failed ?? 0,
    skipped: counts.skipped ?? 0,
    opt_outs: optOuts?.n ?? 0,
    replies: replies?.n ?? 0,
    attributed_orders: attributed?.orders ?? 0,
    attributed_revenue_paise: attributed?.revenue ?? 0,
    attribution_window_days: attributionDays,
    estimated_spend_paise: c.spent_paise,
    budget_cap_paise: c.budget_cap_paise,
    recipients,
  };
}
