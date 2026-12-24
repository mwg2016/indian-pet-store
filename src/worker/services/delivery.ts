import { z } from "zod";
import { all, assert, auditStmt, batch, type Ctx, first, requirePerm, run, stmt } from "../lib/context";
import { invalid, notFound } from "../lib/errors";
import { nowIso } from "../lib/time";
import type { Db } from "../lib/db";

export const ZoneInput = z.object({
  id: z.number().int().optional().describe("Omit to create a new zone"),
  name: z.string().trim().min(2).max(80),
  pincodes: z
    .array(z.string().regex(/^[1-9]\d{0,5}$/, "Use a 6-digit PIN code, or its first 1 to 5 digits"))
    .min(1)
    .max(500)
    .describe("Full 6-digit PIN codes, or leading digits that cover every PIN code starting with them (\"40\" covers 40xxxx; \"1\" to \"9\" is all of India). When several zones match, the longest entry wins."),
  fee_paise: z.number().int().min(0).max(1_000_000),
  free_delivery_threshold_paise: z.number().int().min(0).optional().nullable(),
  min_order_paise: z.number().int().min(0).default(0),
  cod_available: z.boolean().default(true),
  estimated_window: z.string().max(120).optional().nullable(),
  delivery_notes: z.string().max(500).optional().nullable(),
  is_active: z.boolean().default(true),
});

export async function listZones(ctx: Ctx) {
  requirePerm(ctx, "delivery:read");
  const zones = await all<any>(ctx.db, "SELECT * FROM delivery_zones ORDER BY name");
  const pins = await all<{ pincode: string; zone_id: number }>(ctx.db, "SELECT pincode, zone_id FROM delivery_zone_pincodes ORDER BY pincode");
  return zones.map((z) => ({ ...z, pincodes: pins.filter((p) => p.zone_id === z.id).map((p) => p.pincode) }));
}

export async function upsertZone(ctx: Ctx, input: z.infer<typeof ZoneInput>) {
  requirePerm(ctx, "delivery:write");
  const now = nowIso();
  let id = input.id;
  const before = id ? await first(ctx.db, "SELECT * FROM delivery_zones WHERE id = ?", id) : null;
  if (id && !before) throw notFound("Delivery zone");
  // A PIN code belongs to exactly one zone.
  const clash = await all<{ pincode: string; zone_id: number }>(
    ctx.db,
    `SELECT pincode, zone_id FROM delivery_zone_pincodes WHERE pincode IN (${input.pincodes.map(() => "?").join(",")}) AND zone_id != ?`,
    ...input.pincodes, id ?? 0,
  );
  if (clash.length) throw invalid(`Already in another zone: ${clash.map((c) => `${c.pincode} (zone ${c.zone_id})`).join(", ")}`);
  if (!id) {
    const r = await run(
      ctx.db,
      `INSERT INTO delivery_zones (name, fee_paise, free_delivery_threshold_paise, min_order_paise, cod_available, estimated_window, delivery_notes, is_active, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      input.name, input.fee_paise, input.free_delivery_threshold_paise ?? null, input.min_order_paise, input.cod_available ? 1 : 0, input.estimated_window ?? null, input.delivery_notes ?? null, input.is_active ? 1 : 0, now, now,
    );
    id = r.meta.last_row_id as number;
  } else {
    await run(
      ctx.db,
      `UPDATE delivery_zones SET name=?, fee_paise=?, free_delivery_threshold_paise=?, min_order_paise=?, cod_available=?, estimated_window=?, delivery_notes=?, is_active=?, updated_at=? WHERE id=?`,
      input.name, input.fee_paise, input.free_delivery_threshold_paise ?? null, input.min_order_paise, input.cod_available ? 1 : 0, input.estimated_window ?? null, input.delivery_notes ?? null, input.is_active ? 1 : 0, now, id,
    );
  }
  await batch(ctx.db, [
    stmt(ctx.db, "DELETE FROM delivery_zone_pincodes WHERE zone_id = ?", id),
    ...input.pincodes.map((p) => stmt(ctx.db, "INSERT INTO delivery_zone_pincodes (pincode, zone_id) VALUES (?,?)", p, id)),
    auditStmt(ctx, { action: input.id ? "delivery_zone.update" : "delivery_zone.create", resourceType: "delivery_zone", resourceId: id, before, after: input }),
  ]);
  return (await listZones(ctx)).find((z) => z.id === id);
}

export interface ZoneLookup {
  serviceable: boolean;
  zone?: { id: number; name: string; fee_paise: number; free_delivery_threshold_paise: number | null; min_order_paise: number; cod_available: boolean; estimated_window: string | null; delivery_notes: string | null };
}

/**
 * The active zone for a PIN code. A zone lists full PIN codes and/or leading digits ("40", or "1" to "9"
 * for all of India); the longest matching entry wins, so a city can have its own terms inside a
 * country-wide zone. Inactive zones are skipped.
 */
export async function lookupPincode(db: Db, pincode: string): Promise<ZoneLookup> {
  if (!/^[1-9]\d{5}$/.test(pincode)) return { serviceable: false };
  const z = await first<any>(
    db,
    `SELECT z.* FROM delivery_zone_pincodes p JOIN delivery_zones z ON z.id = p.zone_id
     WHERE p.pincode IN (?,?,?,?,?,?) AND z.is_active = 1 ORDER BY length(p.pincode) DESC, z.id LIMIT 1`,
    ...[1, 2, 3, 4, 5, 6].map((n) => pincode.slice(0, n)),
  );
  if (!z) return { serviceable: false };
  return {
    serviceable: true,
    zone: {
      id: z.id,
      name: z.name,
      fee_paise: z.fee_paise,
      free_delivery_threshold_paise: z.free_delivery_threshold_paise,
      min_order_paise: z.min_order_paise,
      cod_available: !!z.cod_available,
      estimated_window: z.estimated_window,
      delivery_notes: z.delivery_notes,
    },
  };
}

export async function deleteZone(ctx: Ctx, id: number) {
  requirePerm(ctx, "delivery:write");
  const z = await first(ctx.db, "SELECT * FROM delivery_zones WHERE id = ?", id);
  assert(z, notFound("Delivery zone"));
  // Orders reference zones; deactivate instead of deleting.
  await batch(ctx.db, [
    stmt(ctx.db, "UPDATE delivery_zones SET is_active = 0, updated_at = ? WHERE id = ?", nowIso(), id),
    auditStmt(ctx, { action: "delivery_zone.deactivate", resourceType: "delivery_zone", resourceId: id, before: z }),
  ]);
  return { id, is_active: false };
}
