// Business services shared by the REST API and the MCP tools. Phase 0 holds one service and the
// permission check pattern every later service follows: validate input (Zod) → check permission → query.
import { spikeVisits } from "@petcare/db";
import { desc, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

export type Role = "owner" | "admin" | "operations" | "marketing" | "public";
export type Permission = "spike:read" | "spike:write";

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: ["spike:read", "spike:write"],
  admin: ["spike:read", "spike:write"],
  operations: ["spike:read"],
  marketing: ["spike:read"],
  public: ["spike:write"],
};

export class AppError extends Error {
  constructor(public readonly code: "FORBIDDEN" | "VALIDATION_ERROR" | "NOT_FOUND", message: string, public readonly status = 400) {
    super(message);
  }
}

export type Ctx = { db: D1Database; role: Role };

export function can(role: Role, perm: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(perm);
}

function requirePerm(ctx: Ctx, perm: Permission) {
  if (!can(ctx.role, perm)) throw new AppError("FORBIDDEN", `Missing permission ${perm}`, 403);
}

export const RecordVisitInput = z.object({ page: z.enum(["store", "admin"]) });

export async function recordVisit(ctx: Ctx, raw: unknown) {
  requirePerm(ctx, "spike:write");
  const parsed = RecordVisitInput.safeParse(raw);
  if (!parsed.success) throw new AppError("VALIDATION_ERROR", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const [row] = await drizzle(ctx.db).insert(spikeVisits).values({ page: parsed.data.page }).returning();
  return row;
}

export async function visitStats(ctx: Ctx) {
  requirePerm(ctx, "spike:read");
  const db = drizzle(ctx.db);
  const [totals, recent] = await Promise.all([
    db.select({ page: spikeVisits.page, n: sql<number>`count(*)` }).from(spikeVisits).groupBy(spikeVisits.page),
    db.select().from(spikeVisits).orderBy(desc(spikeVisits.id)).limit(5),
  ]);
  return { totals: Object.fromEntries(totals.map((t) => [t.page, t.n])), recent };
}
