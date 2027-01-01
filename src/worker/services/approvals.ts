import { all, assert, audit, type Ctx, first, paging, pageResult, parseJson, requirePerm, run } from "../lib/context";
import { randomToken, sha256Hex } from "../lib/crypto";
import { AppError, forbidden, invalid, notFound } from "../lib/errors";
import { addMinutes, nowIso } from "../lib/time";

/**
 * Human-approval gate for high-risk actions (refunds, campaign sends, customer merges,
 * sensitive settings, bulk destructive changes).
 *
 *  1. preview → creates an immutable approval request (payload + hash) and returns a one-time token.
 *  2. A human with the right role approves it in the admin UI (or, if the owner configured
 *     mcp_confirm_mode = "client", the AI client's own confirmation prompt is the approval).
 *  3. confirm(token) → re-verifies the payload hash, executes once, stores the result.
 */
export type ApprovalAction = "refund" | "campaign_send" | "customer_merge" | "settings_change" | "bulk_archive";

export const APPROVAL_PERM: Record<ApprovalAction, string> = {
  refund: "refunds:approve",
  campaign_send: "campaigns:confirm",
  customer_merge: "customers:merge",
  settings_change: "users:manage",
  bulk_archive: "catalog:write",
};

export async function createApproval(
  ctx: Ctx,
  a: { action: ApprovalAction; resourceType: string; resourceId: string | number; payload: unknown; summary: string; ttlMinutes?: number },
) {
  const token = `apv_${randomToken(24)}`;
  const payloadJson = JSON.stringify(a.payload);
  const now = nowIso();
  const r = await run(
    ctx.db,
    `INSERT INTO approval_requests (token_hash, action, resource_type, resource_id, payload, payload_hash, summary, status, requested_by, requested_source, expires_at, created_at)
     VALUES (?,?,?,?,?,?,?, 'pending', ?,?,?,?)`,
    await sha256Hex(token), a.action, a.resourceType, String(a.resourceId), payloadJson, await sha256Hex(payloadJson), a.summary,
    ctx.actor.label, ctx.source === "mcp" ? "mcp" : "admin", addMinutes(now, a.ttlMinutes ?? 30), now,
  );
  await audit(ctx, { action: `approval.request.${a.action}`, resourceType: a.resourceType, resourceId: a.resourceId, after: { approval_id: r.meta.last_row_id, summary: a.summary } });
  return {
    approval_id: r.meta.last_row_id as number,
    approval_token: token,
    expires_at: addMinutes(now, a.ttlMinutes ?? 30),
    approval_url: `${ctx.env.PUBLIC_BASE_URL}/admin/approvals`,
  };
}

async function load(ctx: Ctx, by: { token?: string; id?: number }) {
  const row = by.token
    ? await first<any>(ctx.db, "SELECT * FROM approval_requests WHERE token_hash = ?", await sha256Hex(by.token))
    : await first<any>(ctx.db, "SELECT * FROM approval_requests WHERE id = ?", by.id ?? 0);
  assert(row, notFound("Approval request"));
  if (row.payload_hash !== (await sha256Hex(row.payload))) throw new AppError("INTERNAL", "Approval payload integrity check failed");
  return row;
}

const closedMessage = (status: string) =>
  status === "failed" ? "This request was already tried and failed, so it is closed. Create a new request to try again" : `This request is already ${status}`;

/** Admin UI: a human approves or rejects a pending request. */
export async function decideApproval(ctx: Ctx, id: number, decision: "approve" | "reject", note?: string | null) {
  if (ctx.source === "mcp") throw forbidden("Approvals must be decided by a person in the admin panel");
  const row = await load(ctx, { id });
  requirePerm(ctx, APPROVAL_PERM[row.action as ApprovalAction]);
  if (row.status !== "pending") throw invalid(closedMessage(row.status));
  if (row.expires_at < nowIso()) {
    await run(ctx.db, "UPDATE approval_requests SET status = 'expired' WHERE id = ?", id);
    throw invalid("This approval request has expired; create a new preview");
  }
  const status = decision === "approve" ? "approved" : "rejected";
  const r = await run(ctx.db, "UPDATE approval_requests SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ? AND status = 'pending'", status, ctx.actor.label, nowIso(), note ?? null, id);
  if (!r.meta.changes) throw invalid("This request was decided by someone else");
  await audit(ctx, { action: `approval.${decision}`, resourceType: row.resource_type, resourceId: row.resource_id, after: { approval_id: id, action: row.action, note: note ?? null } });
  const { token_hash: _t, payload_hash: _p, ...safe } = row;
  return { ...safe, status, decision_note: note ?? null, payload: parseJson(row.payload, {}) };
}

/**
 * Claim an approval for execution. Returns the immutable payload. Exactly-once: the status
 * flips to 'executed' via a conditional update before the caller performs the action.
 */
export async function claimApproval(ctx: Ctx, by: { token?: string; id?: number }, expectedAction: ApprovalAction, opts: { mcpConfirmMode: "admin_ui" | "client" }) {
  const row = await load(ctx, by);
  if (row.action !== expectedAction) throw invalid("This approval token is for a different action");
  requirePerm(ctx, APPROVAL_PERM[expectedAction]);
  if (row.status === "executed") return { alreadyExecuted: true as const, row, payload: parseJson<any>(row.payload, {}), result: parseJson<any>(row.result, null) };
  if (row.status === "rejected" || row.status === "expired" || row.status === "failed") throw invalid(closedMessage(row.status));
  if (row.expires_at < nowIso() && row.status === "pending") throw invalid("This approval request has expired; create a new preview");

  const humanApproved = row.status === "approved";
  const adminConfirming = ctx.source === "admin"; // a person clicked Confirm on the preview in the admin UI
  const mcpClientMode = ctx.source === "mcp" && opts.mcpConfirmMode === "client";
  if (!humanApproved && !adminConfirming && !mcpClientMode) {
    throw new AppError("APPROVAL_REQUIRED", "A person must approve this in the admin panel (Approvals) before it can run. Ask the owner to approve, then call confirm again with the same token.", {
      approval_id: row.id,
      approval_url: `${ctx.env.PUBLIC_BASE_URL}/admin/approvals`,
      summary: row.summary,
    });
  }
  const r = await run(ctx.db, "UPDATE approval_requests SET status = 'executed', executed_at = ?, decided_by = COALESCE(decided_by, ?), decided_at = COALESCE(decided_at, ?) WHERE id = ? AND status IN ('pending','approved')", nowIso(), ctx.actor.label, nowIso(), row.id);
  if (!r.meta.changes) throw invalid("This request is already being executed");
  return { alreadyExecuted: false as const, row, payload: parseJson<any>(row.payload, {}), result: null };
}

export async function finishApproval(ctx: Ctx, id: number, ok: boolean, result: unknown) {
  await run(ctx.db, "UPDATE approval_requests SET status = ?, result = ? WHERE id = ?", ok ? "executed" : "failed", JSON.stringify(result ?? null), id);
}

export async function listApprovals(ctx: Ctx, input: { status?: string; page?: number; limit?: number }) {
  requirePerm(ctx, "approvals:decide");
  const p = paging(input);
  const rows = await all<any>(
    ctx.db,
    `SELECT id, action, resource_type, resource_id, summary, status, requested_by, requested_source, decided_by, decided_at, decision_note, executed_at, expires_at, created_at, payload, result
     FROM approval_requests ${input.status ? "WHERE status = ?" : ""} ORDER BY id DESC LIMIT ? OFFSET ?`,
    ...(input.status ? [input.status] : []), p.limit + 1, p.offset,
  );
  return pageResult(rows.map(({ result, ...r }) => ({ ...r, payload: parseJson(r.payload, {}), error: r.status === "failed" ? (parseJson<any>(result, null)?.error ?? null) : null })), p);
}
