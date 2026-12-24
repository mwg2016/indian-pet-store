import { ZodError } from "zod";

export type ErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "OUT_OF_STOCK"
  | "INVALID_TRANSITION"
  | "APPROVAL_REQUIRED"
  | "POLICY_BLOCKED"
  | "RATE_LIMITED"
  | "PAYMENT_ERROR"
  | "PROVIDER_ERROR"
  | "IDEMPOTENCY_MISMATCH"
  | "NOT_CONFIGURED"
  | "INTERNAL";

const STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  OUT_OF_STOCK: 409,
  INVALID_TRANSITION: 409,
  APPROVAL_REQUIRED: 409,
  POLICY_BLOCKED: 422,
  RATE_LIMITED: 429,
  PAYMENT_ERROR: 402,
  PROVIDER_ERROR: 502,
  IDEMPOTENCY_MISMATCH: 422,
  NOT_CONFIGURED: 503,
  INTERNAL: 500,
};

export class AppError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
  get status() {
    return STATUS[this.code];
  }
  toJSON() {
    return { error: { code: this.code, message: this.message, ...(this.details !== undefined ? { details: this.details } : {}) } };
  }
}

export const notFound = (what: string) => new AppError("NOT_FOUND", `${what} not found`);
export const invalid = (message: string, details?: unknown) => new AppError("VALIDATION_ERROR", message, details);
export const forbidden = (message = "You do not have permission for this action") => new AppError("FORBIDDEN", message);
export const conflict = (message: string, details?: unknown) => new AppError("CONFLICT", message, details);
export const blocked = (message: string, details?: unknown) => new AppError("POLICY_BLOCKED", message, details);

/** Constraint names raised by the products trigger (migrations/0001_init.sql), as "CHECK constraint failed: <name>". */
const OUT_OF_STOCK_CONSTRAINTS = ["variants_on_hand_nonneg", "variants_reserved_nonneg", "variants_reserved_le_on_hand"];

/**
 * Map constraint failures to domain errors. D1/SQLite says "UNIQUE constraint failed: t.col" or "CHECK constraint
 * failed: name"; the PostgreSQL triggers (migrations-pg) raise the same texts, and PostgreSQL's own constraint
 * errors (SQLSTATE 23505 / 23514, with the constraint name) are turned into them first.
 */
export function mapDbError(e: unknown): unknown {
  if (e instanceof AppError) return e;
  if (e instanceof ZodError) {
    const first = e.issues[0];
    const where = first?.path?.length ? `${first.path.join(".")}: ` : "";
    return new AppError("VALIDATION_ERROR", `${where}${first?.message ?? "Invalid input"}`, { issues: e.issues.slice(0, 10).map((i) => ({ path: i.path.join("."), message: i.message })) });
  }
  let msg = String((e as Error)?.message ?? e);
  const pg = e as { code?: string; constraint?: string; table?: string; detail?: string } | null;
  if (pg && typeof pg === "object" && (pg.code === "23505" || pg.code === "23514") && !/constraint failed/.test(msg)) {
    if (pg.code === "23514") msg = `CHECK constraint failed: ${pg.constraint ?? ""}`;
    else if (pg.constraint === "order_events_seq_key") msg = "UNIQUE constraint failed: order_events.order_id, order_events.seq";
    else {
      // detail: 'Key (email)=(a@b.in) already exists.' → users.email
      const cols = /^Key \(([^)]*)\)/.exec(pg.detail ?? "")?.[1];
      const named = cols && pg.table ? cols.split(/,\s*/).map((c) => `${pg.table}.${c}`).join(", ") : (pg.constraint ?? "");
      msg = `UNIQUE constraint failed: ${named}`;
    }
  }
  if (OUT_OF_STOCK_CONSTRAINTS.some((c) => msg.includes(`CHECK constraint failed: ${c}`))) {
    return new AppError("OUT_OF_STOCK", "Not enough stock available for one or more items");
  }
  if (msg.includes("UNIQUE constraint failed: order_events")) {
    return new AppError("CONFLICT", "The order was changed by someone else; reload and try again");
  }
  if (msg.includes("discount_codes_usage_limit")) {
    return new AppError("CONFLICT", "This coupon has reached its usage limit");
  }
  if (msg.includes("UNIQUE constraint failed")) {
    // D1: "D1_ERROR: UNIQUE constraint failed: variants.sku: SQLITE_CONSTRAINT"
    const col = /UNIQUE constraint failed: ([\w.]+(?:, [\w.]+)*)/.exec(msg)?.[1];
    return new AppError("CONFLICT", `Duplicate value${col ? ` (${col})` : ""}`);
  }
  if (msg.includes("CHECK constraint failed")) {
    return new AppError("VALIDATION_ERROR", "A value is outside its allowed range");
  }
  return e;
}
