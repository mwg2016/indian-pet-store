/**
 * Which areas the storefront is opened from (admin → Visitor areas).
 *
 * A browser does not reveal its PIN code. Two sources are counted, and never mixed up:
 *  - 'network': Cloudflare's guess from the internet connection. No permission prompt, but on mobile data it is
 *    often another city, so it is always shown as approximate.
 *  - 'customer': a PIN code the visitor typed.
 * Only daily totals are kept (area_visits): no IP address, device or customer.
 */
import { all, type Ctx, requirePerm, run } from "../lib/context";
import type { Db } from "../lib/db";
import { istDate, nowIso } from "../lib/time";

const BOT = /bot|crawl|spider|slurp|headless|lighthouse|preview|facebookexternalhit/i;
const PIN = /^[1-9]\d{5}$/;
const text = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 80) : "");

export interface NetworkPlace { country?: unknown; region?: unknown; city?: unknown; postalCode?: unknown }

/** The place to count for a connection: PIN code and city in India, only the country elsewhere. */
export function placeOf(cf: NetworkPlace | undefined) {
  const country = text(cf?.country).toUpperCase();
  if (country && country !== "IN") return { pincode: "", city: "", state: `Outside India (${country.slice(0, 2)})` };
  const pin = text(cf?.postalCode).replace(/\s/g, "");
  return { pincode: PIN.test(pin) ? pin : "", city: text(cf?.city), state: text(cf?.region) };
}

/** Counts one visit. The page calls this once per browser session, and once per PIN code entered in it. */
export async function recordVisit(db: Db, input: { pincode?: unknown }, cf: NetworkPlace | undefined, userAgent: string | undefined) {
  if (!userAgent || BOT.test(userAgent)) return false;
  const typed = input.pincode !== undefined;
  if (typed && !PIN.test(String(input.pincode))) return false;
  const p = typed ? { pincode: String(input.pincode), city: "", state: "" } : placeOf(cf);
  await run(
    db,
    `INSERT INTO area_visits (day, source, pincode, city, state, visits) VALUES (?, ?, ?, ?, ?, 1)
     ON CONFLICT (day, source, pincode, city, state) DO UPDATE SET visits = area_visits.visits + 1`,
    istDate(nowIso()), typed ? "customer" : "network", p.pincode, p.city, p.state,
  );
  return true;
}

/** Totals per area between two IST dates (both included). */
export async function visitorAreas(ctx: Ctx, input: { from_day: string; to_day: string }) {
  requirePerm(ctx, "reports:read");
  const { from_day: from, to_day: to } = input;
  const start = new Date(`${from}T00:00:00+05:30`).toISOString();
  const end = new Date(new Date(`${to}T00:00:00+05:30`).getTime() + 86_400_000).toISOString();
  const [network, entered, orders, zones, sums] = await Promise.all([
    all<{ pincode: string; city: string; state: string; visits: number }>(ctx.db,
      `SELECT pincode, city, state, SUM(visits) AS visits FROM area_visits WHERE source = 'network' AND day >= ? AND day <= ?
       GROUP BY pincode, city, state ORDER BY visits DESC, pincode, city LIMIT 500`, from, to),
    all<{ pincode: string; visits: number }>(ctx.db,
      `SELECT pincode, SUM(visits) AS visits FROM area_visits WHERE source = 'customer' AND day >= ? AND day <= ?
       GROUP BY pincode ORDER BY visits DESC, pincode LIMIT 500`, from, to),
    all<{ pincode: string; orders: number }>(ctx.db,
      `SELECT pincode, COUNT(*) AS orders FROM orders WHERE pincode IS NOT NULL AND status NOT IN ('cancelled','pending_payment')
       AND placed_at >= ? AND placed_at < ? GROUP BY pincode`, start, end),
    all<{ pincode: string }>(ctx.db, "SELECT p.pincode FROM delivery_zone_pincodes p JOIN delivery_zones z ON z.id = p.zone_id WHERE z.is_active = 1"),
    all<{ source: string; visits: number }>(ctx.db, "SELECT source, SUM(visits) AS visits FROM area_visits WHERE day >= ? AND day <= ? GROUP BY source", from, to),
  ]);
  const ordersBy = new Map(orders.map((o) => [o.pincode, Number(o.orders)]));
  // Zones list full PIN codes or leading digits (services/delivery.ts).
  const served = new Set(zones.map((z) => z.pincode));
  const delivers = (pin: string) => (pin ? [1, 2, 3, 4, 5, 6].some((n) => served.has(pin.slice(0, n))) : null);
  const add = <T extends { pincode: string; visits: number }>(r: T) => ({ ...r, visits: Number(r.visits), orders: ordersBy.get(r.pincode) ?? 0, delivers: delivers(r.pincode) });
  const sum = (s: string) => Number(sums.find((r) => r.source === s)?.visits ?? 0);
  return { from_day: from, to_day: to, total_visits: sum("network"), total_pin_checks: sum("customer"), network: network.map(add), entered: entered.map(add) };
}
