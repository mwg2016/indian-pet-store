/**
 * Daily housekeeping: prunes operational data so the database stays small (D1 Free: 500 MB per
 * database, the default limit on D1; DB_STORAGE_LIMIT_MB sets another, and gives PostgreSQL one).
 *
 * Only operational data is pruned here. Business and legal records — orders, payments, refunds,
 * consent events, audit logs, prescriptions, message history, campaign results — are kept until the
 * owner's advisor sets retention periods (docs/COMPLIANCE.md).
 */
import type { Env } from "../env";
import { batch, first, pick, run, stmt } from "../lib/context";
import { addDaysIso, istDate, nowIso } from "../lib/time";
import type { Db, DbStatement } from "../lib/db";

export const RETENTION_DAYS = {
  /** Sent or cancelled message jobs. The messages table keeps what was sent and its delivery status. */
  outbox_sent: 60,
  /** Failed, dead-letter and ambiguous jobs stay visible longer for follow-up. */
  outbox_failed: 180,
  /** Webhook ids kept only to drop duplicate deliveries; far longer than provider retry windows. */
  webhook_event_ids: 30,
  otp_codes: 2,
  /** Counted from the session's expiry, not its start. */
  staff_sessions_after_expiry: 7,
  customer_sessions_after_expiry: 7,
  idempotency_keys: 7,
  /** Daily request and row counters (services/usage.ts). */
  usage_counters: 7,
  /** PIN codes outside the delivery zones, counted from the last visit (services/visitors.ts). */
  area_visits: 180,
} as const;

/** Rows deleted per table per run. If a table has more, the next cron run (10 min later) continues. */
export const PRUNE_BATCH = 2000;

type State = { date: string; more: boolean; deleted?: Record<string, number> };

/**
 * Runs once per IST day (the first cron run after midnight IST), and again on following runs only
 * while a table still had more than one batch to delete. Costs one indexed read on skipped runs; the
 * work itself is a single batch (one transaction, one round trip).
 */
export async function housekeeping(env: Env) {
  const now = nowIso();
  const today = istDate(now);
  const row = await first<{ value: string }>(env.DB, "SELECT value FROM system_state WHERE key = 'housekeeping'");
  const last = row ? (JSON.parse(row.value) as State) : null;
  if (last && last.date === today && !last.more) return { skipped: true };

  const ago = (days: number) => addDaysIso(now, -days);
  // No DELETE … LIMIT: the rowids (SQLite) / ctids (PostgreSQL) of up to PRUNE_BATCH matching rows.
  const prune = (table: string, where: string, ...params: unknown[]) =>
    stmt(env.DB, pick(env.DB,
      `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${where} LIMIT ${PRUNE_BATCH})`,
      `DELETE FROM ${table} WHERE ctid = ANY (ARRAY(SELECT ctid FROM ${table} WHERE ${where} LIMIT ${PRUNE_BATCH}))`), ...params);
  const jobs: [string, DbStatement][] = [
    ["outbox_sent", prune("outbox_jobs", "status IN ('done','cancelled') AND updated_at < ?", ago(RETENTION_DAYS.outbox_sent))],
    ["outbox_failed", prune("outbox_jobs", "status IN ('failed','dead','ambiguous') AND updated_at < ?", ago(RETENTION_DAYS.outbox_failed))],
    ["webhook_events", prune("webhook_events", "received_at < ?", ago(RETENTION_DAYS.webhook_event_ids))],
    ["otp_codes", prune("otp_codes", "created_at < ?", ago(RETENTION_DAYS.otp_codes))],
    ["sessions", prune("sessions", "expires_at < ?", ago(RETENTION_DAYS.staff_sessions_after_expiry))],
    ["customer_sessions", prune("customer_sessions", "expires_at < ?", ago(RETENTION_DAYS.customer_sessions_after_expiry))],
    ["idempotency_keys", prune("idempotency_keys", "created_at < ?", ago(RETENTION_DAYS.idempotency_keys))],
    ["usage_counters", prune("system_state", "key LIKE 'usage:%' AND updated_at < ?", ago(RETENTION_DAYS.usage_counters))],
  ];
  // Outside `jobs`: a WITHOUT ROWID table with few rows, deleted in one go.
  const pruneVisits = stmt(env.DB, "DELETE FROM area_visits WHERE last_seen_at < ?", ago(RETENTION_DAYS.area_visits));
  const results = await batch(env.DB, [
    // Cosmetic: approvals are also checked for expiry whenever they are used.
    stmt(env.DB, "UPDATE approval_requests SET status = 'expired' WHERE status IN ('pending','approved') AND expires_at < ?", now),
    ...jobs.map(([, s]) => s),
    pruneVisits,
  ]);
  const deleted = Object.fromEntries(jobs.map(([name], i) => [name, results[i + 1]?.meta.changes ?? 0]));
  const more = Object.values(deleted).some((n) => n >= PRUNE_BATCH);
  const state: State = { date: today, more, deleted };
  await run(
    env.DB,
    "INSERT INTO system_state (key, value, updated_at) VALUES ('housekeeping', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    JSON.stringify(state),
    now,
  );
  const storage = await storageUsage(env.DB, env.DB_STORAGE_LIMIT_MB);
  if (storage.level !== "ok") console.warn(`Database storage ${storage.level}: ${(storage.db_bytes / 1e6).toFixed(1)} MB of ${(storage.limit_bytes ?? 0) / 1e6} MB`);
  return { deleted, more, storage_pct: storage.pct };
}

const GROWTH_TABLES = ["orders", "customers", "messages", "audit_logs", "campaign_recipients", "inventory_movements", "outbox_jobs", "webhook_events"] as const;

/** D1's size limit for one database on the Free plan (docs/DATA_BUDGET.md, from Cloudflare's D1 limits page). */
export const D1_FREE_LIMIT_MB = 500;

/**
 * Storage limit from DB_STORAGE_LIMIT_MB (decimal MB, as hosting plans state them). Unset: D1's Free-plan limit on
 * D1, and none on PostgreSQL (its limit depends on the provider's plan).
 */
export function storageLimitBytes(limitMb: string | undefined, dialect?: string): number | null {
  const mb = Number(limitMb);
  if (limitMb && Number.isFinite(mb) && mb > 0) return Math.round(mb * 1000 * 1000);
  return dialect === "sqlite" ? D1_FREE_LIMIT_MB * 1000 * 1000 : null;
}

/**
 * Size of the whole database file (tables and indexes) as D1 reports it with every query (meta.size_after) — on
 * PostgreSQL the tables, indexes and TOAST of the app's schema — plus approximate row counts — MAX(id) reads one index entry per table where COUNT(*) would scan every row. One query.
 * Without a configured limit there is no percentage and the level stays "ok".
 */
export async function storageUsage(db: Db, limitMb?: string) {
  const pgSize = pick(db, "", `, (SELECT COALESCE(SUM(pg_total_relation_size(c.oid)), 0) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                                 WHERE n.nspname = current_schema() AND c.relkind IN ('r', 'm')) AS schema_bytes`);
  const res = await db.prepare(`SELECT ${GROWTH_TABLES.map((t) => `(SELECT COALESCE(MAX(id), 0) FROM ${t}) AS ${t}`).join(", ")}${pgSize}`).all<Record<string, number>>();
  const row = res.results[0];
  const dbBytes = db.dialect === "postgres" ? Number(row?.schema_bytes ?? 0) : res.meta.size_after;
  const limit = storageLimitBytes(limitMb, db.dialect);
  const pct = limit ? Math.round((dbBytes / limit) * 1000) / 10 : null;
  return {
    db_bytes: dbBytes,
    limit_bytes: limit,
    pct,
    level: pct == null ? "ok" : pct >= 80 ? "critical" : pct >= 60 ? "warning" : "ok",
    approx_rows: Object.fromEntries(GROWTH_TABLES.map((t) => [t, row?.[t] ?? 0])),
    retention_days: RETENTION_DAYS,
  } as const;
}
