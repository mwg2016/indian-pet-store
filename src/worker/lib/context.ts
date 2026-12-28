import type { Env } from "../env";
import type { Db, DbResult, DbStatement } from "./db";
import { AppError, forbidden, mapDbError } from "./errors";
import { nowIso } from "./time";

export type Role = "owner" | "admin" | "operations" | "marketing";
export type Source = "admin" | "mcp" | "storefront" | "cron" | "webhook";

export interface Actor {
  type: "user" | "mcp" | "customer" | "system" | "webhook";
  id: string | null;
  label: string; // human-readable, e.g. "priya@store.in" or "mcp:priya@store.in (Claude)"
  userId?: number;
  role?: Role;
  scopes?: string[];
}

export interface Ctx {
  env: Env;
  db: Db; // per-invocation D1 handle (lib/db.ts)
  actor: Actor;
  source: Source;
  requestId: string;
  ip?: string | null;
  perms: Set<string>;
  waitUntil?: (p: Promise<unknown>) => void;
}

// ── Role → permission matrix (mirrors the roles table; enforced here, server-side, on every call) ──
const ALL = "*";
export const ROLE_PERMISSIONS: Record<Role, string[]> = {
  owner: [ALL],
  admin: [
    "catalog:*", "inventory:*", "customers:*", "segments:*", "orders:*", "payments:*", "refunds:*",
    "discounts:*", "delivery:*", "reminders:*", "messages:*", "campaigns:*", "reports:read",
    "settings:read", "settings:write", "audit:read", "approvals:decide", "rx:review",
  ],
  operations: [
    "catalog:read", "catalog:write", "inventory:write", "customers:read", "customers:write", "customers:pii",
    "orders:read", "orders:write", "payments:read", "payments:write", "delivery:read", "delivery:write",
    "reminders:read", "reminders:write", "messages:read", "messages:send", "discounts:read", "reports:read",
    "settings:read", "refunds:request",
  ],
  marketing: [
    "catalog:read", "customers:read", "segments:write", "discounts:read", "discounts:write", "campaigns:read",
    "campaigns:write", "messages:read", "reminders:read", "reports:read", "delivery:read", "settings:read",
  ],
};

/** OAuth scopes offered to MCP clients and the permissions each one unlocks. */
export const MCP_SCOPES: Record<string, { label: string; perms: string[] }> = {
  "catalog.read": { label: "Read products, categories and stock", perms: ["catalog:read"] },
  "catalog.write": { label: "Create/edit products, variants and adjust stock", perms: ["catalog:write", "inventory:write"] },
  "customers.read": { label: "Read customers, tags and groups (contact details masked)", perms: ["customers:read"] },
  "customers.pii": { label: "See full phone numbers and addresses", perms: ["customers:pii"] },
  "customers.write": { label: "Create/edit customers, tags, groups, merge (with approval)", perms: ["customers:write", "customers:merge", "segments:write"] },
  "orders.read": { label: "Read orders and payments", perms: ["orders:read", "payments:read"] },
  "orders.write": { label: "Create orders, change status, record COD, request refunds", perms: ["orders:write", "payments:write", "refunds:request", "refunds:approve"] },
  "discounts.read": { label: "Read discounts", perms: ["discounts:read"] },
  "discounts.write": { label: "Create/edit/disable discounts", perms: ["discounts:write"] },
  "reminders.read": { label: "Read replenishment reminders", perms: ["reminders:read"] },
  "reminders.write": { label: "Create/reschedule/cancel reminders", perms: ["reminders:write"] },
  "whatsapp.read": { label: "Read WhatsApp templates, conversations and campaign reports", perms: ["messages:read", "campaigns:read"] },
  "whatsapp.write": { label: "Send permitted replies, draft campaigns, request campaign sends (with approval)", perms: ["messages:send", "campaigns:write", "campaigns:confirm", "segments:write"] },
  "reports.read": { label: "Read sales/inventory/customer reports, delivery zones, settings and audit log", perms: ["reports:read", "audit:read", "settings:read", "delivery:read"] },
  "settings.write": { label: "Change delivery zones and non-secret store settings", perms: ["settings:write", "delivery:write"] },
};

function matches(granted: string, perm: string) {
  if (granted === ALL || granted === perm) return true;
  if (granted.endsWith(":*")) return perm.startsWith(granted.slice(0, -1));
  return false;
}

export function expandPerms(granted: string[], universe: string[]): Set<string> {
  return new Set(universe.filter((p) => granted.some((g) => matches(g, p))));
}

export const ALL_PERMISSIONS = [
  "catalog:read", "catalog:write", "catalog:delete", "inventory:write", "customers:read", "customers:write", "customers:pii", "customers:merge",
  "customers:delete", "segments:write", "orders:read", "orders:write", "payments:read", "payments:write", "refunds:request",
  "refunds:approve", "discounts:read", "discounts:write", "delivery:read", "delivery:write", "reminders:read", "reminders:write",
  "messages:read", "messages:send", "campaigns:read", "campaigns:write", "campaigns:confirm", "reports:read", "settings:read",
  "settings:write", "audit:read", "approvals:decide", "rx:review", "users:manage",
];

export function permsForRole(role: Role): Set<string> {
  return expandPerms(ROLE_PERMISSIONS[role] ?? [], ALL_PERMISSIONS);
}

/** MCP effective permissions = role permissions ∩ granted OAuth scopes (no AI-only escalation). */
export function permsForMcp(role: Role, scopes: string[]): Set<string> {
  const rolePerms = permsForRole(role);
  const scopePerms = new Set(scopes.flatMap((s) => MCP_SCOPES[s]?.perms ?? []));
  return new Set([...rolePerms].filter((p) => scopePerms.has(p)));
}

export function can(ctx: Ctx, perm: string) {
  return ctx.perms.has(perm);
}

export function requirePerm(ctx: Ctx, perm: string) {
  if (!ctx.perms.has(perm)) throw forbidden(`Missing permission: ${perm}`);
}

export function canSeePII(ctx: Ctx) {
  return ctx.perms.has("customers:pii");
}

export function systemCtx(env: Env, source: Source = "cron", waitUntil?: (p: Promise<unknown>) => void): Ctx {
  return {
    env,
    db: env.DB,
    actor: { type: "system", id: null, label: "system" },
    source,
    requestId: crypto.randomUUID(),
    perms: new Set(ALL_PERMISSIONS),
    waitUntil,
  };
}

// ── Database helpers (lib/db.ts: D1 or PostgreSQL; `?` placeholders) ──

/**
 * The SQL for the database in use, where SQLite (D1) and PostgreSQL differ: `pick(db, sqliteSql, postgresSql)`.
 * Write each statement once when it runs on both (plain SELECT/INSERT/UPDATE, LIKE, COALESCE, CASE, the
 * product_variants view …); JSON functions, group_concat/string_agg, date maths and changes() need pick().
 */
export const pick = <T>(db: Db, sqlite: T, postgres: T): T => (db.dialect === "postgres" ? postgres : sqlite);
/** The larger of two or more values: SQLite's scalar max(a, b), PostgreSQL's GREATEST(a, b). */
export const greatest = (db: Db) => pick(db, "max", "GREATEST");

export async function all<T = Record<string, unknown>>(db: Db, sql: string, ...params: unknown[]): Promise<T[]> {
  const r = await db.prepare(sql).bind(...params).all<T>();
  return r.results ?? [];
}

export async function first<T = Record<string, unknown>>(db: Db, sql: string, ...params: unknown[]): Promise<T | null> {
  return (await db.prepare(sql).bind(...params).first<T>()) ?? null;
}

export async function run(db: Db, sql: string, ...params: unknown[]): Promise<DbResult> {
  try {
    return await db.prepare(sql).bind(...params).run();
  } catch (e) {
    throw mapDbError(e);
  }
}

/** Atomic: every statement commits, or none does (one transaction, one round trip). */
export async function batch(db: Db, stmts: DbStatement[]): Promise<DbResult[]> {
  if (!stmts.length) return [];
  try {
    return await db.batch(stmts);
  } catch (e) {
    throw mapDbError(e);
  }
}

export function stmt(db: Db, sql: string, ...params: unknown[]): DbStatement {
  return db.prepare(sql).bind(...params);
}

export interface PageInput {
  page?: number;
  limit?: number;
}
/**
 * User text for a LIKE pattern: `\\`, `%` and `_` match themselves. SQLite has no default LIKE escape, so every
 * pattern built with this needs `ESCAPE '\'` after it (see LIKE_ESC). SQLite's LIKE ignores ASCII case; on
 * PostgreSQL lib/db.ts sends LIKE as ILIKE, so it does there too.
 */
export const LIKE_ESC = "ESCAPE '\\'";
export const likeText = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);

export function paging(input: PageInput, max = 100) {
  const limit = Math.min(Math.max(1, Math.floor(input.limit ?? 25)), max);
  const page = Math.max(1, Math.floor(input.page ?? 1));
  return { limit, page, offset: (page - 1) * limit };
}
export function pageResult<T>(rows: T[], p: { limit: number; page: number }) {
  const has_more = rows.length > p.limit;
  return { items: has_more ? rows.slice(0, p.limit) : rows, page: p.page, limit: p.limit, has_more };
}

// ── Audit (append-only, redacted) ──
const SENSITIVE = /(token|secret|password|signature|otp|code_hash|authorization|cookie|card|upi_pin|file_key)/i;
export function redact(value: unknown, depth = 0): unknown {
  if (value == null || depth > 4) return value;
  if (typeof value === "string") return value.length > 500 ? value.slice(0, 500) + "…" : value;
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = SENSITIVE.test(k) ? "[redacted]" : redact(v, depth + 1);
    return out;
  }
  return value;
}

export interface AuditEntry {
  action: string;
  resourceType?: string;
  resourceId?: string | number | null;
  before?: unknown;
  after?: unknown;
  outcome?: "success" | "denied" | "error";
  detail?: string;
  /**
   * SQL condition (no parameters): the row is written only when it holds, e.g. "changes() = 1" after a
   * compare-and-set in a D1 batch, or "EXISTS (SELECT 1 FROM u)" inside a PostgreSQL CTE that names `u`.
   */
  onlyIf?: string;
}

export function auditStmt(ctx: Ctx, e: AuditEntry): DbStatement {
  return ctx.db
    .prepare(
      `INSERT INTO audit_logs (actor_type, actor_id, actor_label, source, action, resource_type, resource_id, before_json, after_json, outcome, detail, request_id, ip, created_at)
       ${e.onlyIf ? `SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE ${e.onlyIf}` : "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)"}`,
    )
    .bind(
      ctx.actor.type,
      ctx.actor.id,
      ctx.actor.label,
      ctx.source,
      e.action,
      e.resourceType ?? null,
      e.resourceId == null ? null : String(e.resourceId),
      e.before === undefined ? null : JSON.stringify(redact(e.before)),
      e.after === undefined ? null : JSON.stringify(redact(e.after)),
      e.outcome ?? "success",
      e.detail ?? null,
      ctx.requestId,
      ctx.ip ?? null,
      nowIso(),
    );
}

export async function audit(ctx: Ctx, e: AuditEntry) {
  try {
    await auditStmt(ctx, e).run();
  } catch (err) {
    console.error("audit write failed", (err as Error).message);
  }
}

export function assert(cond: unknown, err: AppError): asserts cond {
  if (!cond) throw err;
}

export function parseJson<T>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}
