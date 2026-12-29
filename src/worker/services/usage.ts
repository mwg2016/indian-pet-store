/**
 * Today's use of the free plan's daily limits: Worker requests and D1 rows read / written (docs/DATA_BUDGET.md).
 *
 * Counting must not use up what it counts, so each isolate adds up in memory and writes a total only now and then.
 * Totals not yet written are lost when an isolate stops, and queries that run after the response are not seen: the
 * numbers are a floor, good for a warning. The exact ones are in the Cloudflare dashboard.
 */
import type { Env } from "../env";
import { all, batch, stmt } from "../lib/context";
import type { Db } from "../lib/db";
import { nowIso } from "../lib/time";

export const FREE_DAILY_LIMITS = { requests: 100_000, rows_read: 5_000_000, rows_written: 100_000 } as const;
type Metric = keyof typeof FREE_DAILY_LIMITS;
const METRICS = Object.keys(FREE_DAILY_LIMITS) as Metric[];
type Counts = Record<Metric, number>;

const FLUSH_MS = 5 * 60_000;
const FLUSH_AT: Counts = { requests: 100, rows_read: 50_000, rows_written: 500 };

/** Cloudflare's days start at 00:00 UTC. */
const utcDay = () => nowIso().slice(0, 10);
const zero = (): Counts => ({ requests: 0, rows_read: 0, rows_written: 0 });
let pending = { day: utcDay(), since: Date.now(), counts: zero() };

/** Adds one finished invocation. Returns the totals to write when it is time to, else null. */
export function addUsage(stats: Db["stats"], force = false): { day: string; counts: Counts } | null {
  const day = utcDay();
  // Totals left from yesterday are written under yesterday, with this invocation (a rounding error at midnight).
  const c = pending.counts;
  c.requests += 1;
  c.rows_read += stats.rowsRead;
  c.rows_written += stats.rowsWritten;
  const due = force || day !== pending.day || Date.now() - pending.since >= FLUSH_MS || METRICS.some((m) => c[m] >= FLUSH_AT[m]);
  if (!due) return null;
  const out = { day: pending.day, counts: c };
  pending = { day, since: Date.now(), counts: zero() };
  return out;
}

export async function saveUsage(db: Db, { day, counts }: { day: string; counts: Counts }) {
  const now = nowIso();
  await batch(db, METRICS.filter((m) => counts[m] > 0).map((m) =>
    stmt(db, `INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, ?)
              ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(system_state.value AS INTEGER) + CAST(excluded.value AS INTEGER) AS TEXT), updated_at = excluded.updated_at`,
      `usage:${day}:${m}`, String(counts[m]), now)));
}

/** Counts an invocation; a failure here never affects the request. */
export function trackUsage(db: Db, ctx: ExecutionContext) {
  const totals = addUsage(db.stats);
  if (totals) ctx.waitUntil(saveUsage(db, totals).catch((e) => console.error("usage", (e as Error).message)));
}

export type UsageLevel = "ok" | "warning" | "critical";
export const usageLevel = (pct: number | null): UsageLevel => (pct == null ? "ok" : pct >= 80 ? "critical" : pct >= 60 ? "warning" : "ok");

/** Row limits apply on D1 only. USAGE_LIMITS=off (a paid Cloudflare plan) keeps the counts and drops the limits. */
export async function dailyUsage(db: Db, setting?: string) {
  const day = utcDay();
  const rows = await all<{ key: string; value: string }>(db, "SELECT key, value FROM system_state WHERE key IN (?, ?, ?)", ...METRICS.map((m) => `usage:${day}:${m}`));
  const off = (setting ?? "").trim().toLowerCase() === "off";
  const metrics = METRICS.map((name) => {
    const used = Number(rows.find((r) => r.key === `usage:${day}:${name}`)?.value ?? 0);
    const limit = off || (name !== "requests" && db.dialect !== "sqlite") ? null : FREE_DAILY_LIMITS[name];
    const pct = limit ? Math.round((used / limit) * 1000) / 10 : null;
    return { name, used, limit, pct, level: usageLevel(pct) };
  });
  const level: UsageLevel = metrics.some((m) => m.level === "critical") ? "critical" : metrics.some((m) => m.level === "warning") ? "warning" : "ok";
  return { day_utc: day, level, metrics };
}

/** Cron step: writes this isolate's totals and logs a line while a limit is close (docs/DATA_BUDGET.md: getting it by email). */
export async function checkUsage(env: Env) {
  const totals = addUsage(env.DB.stats, true);
  if (totals) await saveUsage(env.DB, totals);
  const usage = await dailyUsage(env.DB, env.USAGE_LIMITS);
  for (const m of usage.metrics) {
    if (m.level === "ok") continue;
    console[m.level === "critical" ? "error" : "warn"](`Free plan usage ${m.level}: ${m.name} ${m.used} of ${m.limit} today (${m.pct}%), resets at 05:30 IST`);
  }
  return { level: usage.level };
}
