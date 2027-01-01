/**
 * PIN codes the storefront is opened from that no active delivery zone covers (admin → Visitor areas): where people
 * want the shop, but it does not deliver yet. Visits from inside a zone are not stored.
 *
 * A browser does not reveal its PIN code, so there are two counts per PIN code:
 *  - visits: Cloudflare's guess from the internet connection. No permission prompt, but on mobile data it is often
 *    another city, so it is always shown as approximate.
 *  - pin_checks: the visitor typed this PIN code.
 * One row per PIN code with running counts (area_visits): no IP address, device or customer.
 */
import { all, type Ctx, requirePerm, run } from "../lib/context";
import type { Db } from "../lib/db";
import { nowIso } from "../lib/time";
import { lookupPincode } from "./delivery";

const BOT = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit/i;
const PIN = /^[1-9]\d{5}$/;
const text = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 80) : "");

export interface NetworkPlace { country?: unknown; region?: unknown; city?: unknown; postalCode?: unknown }

/** The Indian PIN code a connection points to, or null when it is abroad or has none. */
export function placeOf(cf: NetworkPlace | undefined) {
  const country = text(cf?.country).toUpperCase();
  const pincode = text(cf?.postalCode).replace(/\s/g, "");
  if ((country && country !== "IN") || !PIN.test(pincode)) return null;
  return { pincode, city: text(cf?.city), state: text(cf?.region) };
}

/**
 * Counts one visit if its PIN code is outside every active zone. The page calls this once per browser session, and
 * once per PIN code entered in it.
 */
export async function recordVisit(db: Db, input: { pincode?: unknown }, cf: NetworkPlace | undefined, userAgent: string | undefined) {
  if (!userAgent || BOT.test(userAgent)) return false;
  const typed = input.pincode !== undefined;
  const p = typed ? (PIN.test(String(input.pincode)) ? { pincode: String(input.pincode), city: "", state: "" } : null) : placeOf(cf);
  if (!p || (await lookupPincode(db, p.pincode)).serviceable) return false;
  const now = nowIso();
  await run(
    db,
    `INSERT INTO area_visits (pincode, city, state, visits, pin_checks, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (pincode) DO UPDATE SET
       visits = area_visits.visits + excluded.visits, pin_checks = area_visits.pin_checks + excluded.pin_checks, last_seen_at = excluded.last_seen_at,
       city = CASE WHEN excluded.city <> '' THEN excluded.city ELSE area_visits.city END,
       state = CASE WHEN excluded.state <> '' THEN excluded.state ELSE area_visits.state END`,
    p.pincode, p.city, p.state, typed ? 0 : 1, typed ? 1 : 0, now, now,
  );
  return true;
}

/** The counted PIN codes, busiest first. One that a zone covers by now is left out. */
export async function visitorAreas(ctx: Ctx) {
  requirePerm(ctx, "reports:read");
  const [rows, zones] = await Promise.all([
    all<{ pincode: string; city: string; state: string; visits: number; pin_checks: number; first_seen_at: string; last_seen_at: string }>(ctx.db,
      "SELECT pincode, city, state, visits, pin_checks, first_seen_at, last_seen_at FROM area_visits ORDER BY visits + pin_checks DESC, last_seen_at DESC LIMIT 1000"),
    all<{ pincode: string }>(ctx.db, "SELECT p.pincode FROM delivery_zone_pincodes p JOIN delivery_zones z ON z.id = p.zone_id WHERE z.is_active = 1"),
  ]);
  // Zones list full PIN codes or leading digits (services/delivery.ts).
  const served = new Set(zones.map((z) => z.pincode));
  const areas = rows
    .filter((r) => ![1, 2, 3, 4, 5, 6].some((n) => served.has(r.pincode.slice(0, n))))
    .map((r) => ({ ...r, visits: Number(r.visits), pin_checks: Number(r.pin_checks) }));
  return {
    /** The active zones cover every PIN code ("1" to "9"), so nothing can be outside them. */
    covers_all_india: [1, 2, 3, 4, 5, 6, 7, 8, 9].every((d) => served.has(String(d))),
    total_visits: areas.reduce((n, a) => n + a.visits, 0),
    total_pin_checks: areas.reduce((n, a) => n + a.pin_checks, 0),
    areas,
  };
}
