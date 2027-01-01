import { z } from "zod";
import { all, audit, batch, type Ctx, first, requirePerm, stmt } from "../lib/context";
import { forbidden, invalid } from "../lib/errors";
import { nowIso } from "../lib/time";
import type { Db, DbStatement } from "../lib/db";

/** Non-secret store settings. Secrets (API keys, tokens) only ever live in Worker secrets. */
export const DEFAULT_SETTINGS = {
  store: {
    name: "Pawsome Pet Store",
    tagline: "Pet food, supplies & care — delivered locally",
    phone: "+919800000000",
    whatsapp_number: "+919800000000",
    email: "",
    address: "Shop 1, Main Market, Your City",
    city: "Your City",
    state: "Your State",
    gstin: "",
    support_hours: "9 am – 9 pm, all days",
    /** Printed in the storefront footer when set. */
    drug_licence: "",
    /** A coupon code to advertise on the home page; shown only while that coupon is active. */
    featured_coupon: "",
  },
  policies: {
    privacy: "We collect only the details needed to deliver your order (name, mobile number, address) and, if you choose, to send WhatsApp updates. You can change your notification preferences at any time from the link in any message or by replying STOP. We count website visits by approximate area (PIN code) as totals, without storing who visited. We use Microsoft Clarity to see how pages are used (clicks, scrolling and page views); it sets cookies. We never sell your data.",
    terms: "Prices are in INR and include GST unless stated. Orders are confirmed after stock and delivery availability are verified. Regulated veterinary products are sold only where permitted and may require a valid prescription.",
    shipping: "We deliver to listed PIN codes using our own staff. Delivery fees, free-delivery thresholds and estimated windows are shown at checkout before you place the order. Store pickup is available where enabled.",
    returns: "Unopened products can be returned within 7 days of delivery. Food, medicines and opened items cannot be returned for hygiene/safety reasons unless damaged or incorrect. Refunds go back to the original payment method within 5–7 working days.",
  },
  checkout: {
    cod_enabled: true,
    razorpay_enabled: false,
    pickup_enabled: true,
    pickup_address: "Shop 1, Main Market, Your City",
    payment_hold_minutes: 30,
    order_number_prefix: "PS",
    max_qty_per_line: 20,
  },
  compliance: {
    regulated_sales_approved: false, // owner launch gate for any non-ordinary medicine class
    medicine_whatsapp_cleared: false, // written WhatsApp eligibility for medicine-related messages
    rx_review_gate: "fulfillment" as "fulfillment" | "payment",
    policy_version: "2026-12-22",
  },
  messaging: {
    send_window_start_hour: 10,
    send_window_end_hour: 20,
    notify_on: { placed: true, confirmed: true, out_for_delivery: true, delivered: true, cancelled: true, payment_received: true },
    rates_millipaise: { utility: 11500, marketing: 86310, authentication: 11500, service: 0 }, // ₹0.115 / ₹0.8631 indicative
    daily_send_cap: 1000,
    mcp_confirm_mode: "admin_ui" as "admin_ui" | "client",
  },
  reminders: {
    enabled: true,
    default_template: "replenishment_reminder",
  },
};

export type Settings = typeof DEFAULT_SETTINGS;
type Group = keyof Settings;

/** Groups whose change is sensitive: owner-only, and via MCP only through an approval request. */
export const SENSITIVE_GROUPS: Group[] = ["compliance"];
export const SENSITIVE_KEYS = ["messaging.mcp_confirm_mode", "messaging.rates_millipaise", "checkout.razorpay_enabled"];

// Keyed by db.scope (stable per database), not by the Db object, which is new for every invocation.
const cache = new Map<string, { at: number; value: Settings }>();

export async function getSettings(db: Db): Promise<Settings> {
  const hit = cache.get(db.scope);
  if (hit && Date.now() - hit.at < 5_000) return hit.value;
  const rows = await all<{ key: string; value: string }>(db, "SELECT key, value FROM store_settings");
  const merged = structuredClone(DEFAULT_SETTINGS) as Record<string, any>;
  for (const r of rows) {
    if (!(r.key in merged)) continue;
    try {
      merged[r.key] = { ...merged[r.key], ...JSON.parse(r.value) };
    } catch {
      /* ignore corrupt row; defaults stay */
    }
  }
  cache.set(db.scope, { at: Date.now(), value: merged as Settings });
  return merged as Settings;
}

export function invalidateSettings(db: Db) {
  cache.delete(db.scope);
}

export const SettingsPatch = z
  .object({
    store: z.record(z.string(), z.unknown()).optional(),
    policies: z.record(z.string(), z.string().max(20000)).optional(),
    checkout: z.record(z.string(), z.unknown()).optional(),
    compliance: z.record(z.string(), z.unknown()).optional(),
    messaging: z.record(z.string(), z.unknown()).optional(),
    reminders: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export function isSensitivePatch(patch: z.infer<typeof SettingsPatch>): boolean {
  for (const [g, v] of Object.entries(patch)) {
    if (!v) continue;
    if (SENSITIVE_GROUPS.includes(g as Group)) return true;
    for (const k of Object.keys(v)) if (SENSITIVE_KEYS.includes(`${g}.${k}`)) return true;
  }
  return false;
}

/** Apply a settings patch. Unknown keys are rejected; values must match the default's type. */
export async function updateSettings(ctx: Ctx, patch: z.infer<typeof SettingsPatch>, opts: { approved?: boolean } = {}) {
  requirePerm(ctx, "settings:write");
  if (isSensitivePatch(patch) && !ctx.perms.has("users:manage") && !opts.approved) {
    throw forbidden("Compliance and other sensitive settings can only be changed by the owner");
  }
  const current = await getSettings(ctx.db);
  const stmts: DbStatement[] = [];
  const changed: Record<string, unknown> = {};
  for (const [group, values] of Object.entries(patch)) {
    if (!values) continue;
    const defaults = (DEFAULT_SETTINGS as Record<string, any>)[group];
    const next = { ...(current as Record<string, any>)[group] };
    for (const [k, v] of Object.entries(values)) {
      if (!(k in defaults)) throw invalid(`Unknown setting ${group}.${k}`);
      const expected = typeof defaults[k];
      if (expected !== typeof v) throw invalid(`Setting ${group}.${k} must be a ${expected}`);
      next[k] = v;
    }
    if (group === "messaging") {
      const s = Number(next.send_window_start_hour), e = Number(next.send_window_end_hour);
      if (!(s >= 0 && e <= 24 && s < e)) throw invalid("Send window hours must satisfy 0 ≤ start < end ≤ 24");
      if (!["admin_ui", "client"].includes(next.mcp_confirm_mode)) throw invalid("mcp_confirm_mode must be admin_ui or client");
    }
    if (group === "compliance" && !["fulfillment", "payment"].includes(next.rx_review_gate)) throw invalid("rx_review_gate must be fulfillment or payment");
    changed[group] = values;
    stmts.push(
      stmt(ctx.db, "INSERT INTO store_settings (key, value, updated_at, updated_by) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by", group, JSON.stringify(next), nowIso(), ctx.actor.label),
    );
  }
  await batch(ctx.db, stmts);
  invalidateSettings(ctx.db);
  await audit(ctx, { action: "settings.update", resourceType: "settings", resourceId: Object.keys(changed).join(","), after: changed });
  return getSettings(ctx.db);
}

/** Whether a discount's eligibility JSON limits it to some products, categories or customers. */
function hasLimits(json: string | null): boolean {
  try {
    const e = JSON.parse(json || "{}") as Record<string, unknown>;
    return Object.values(e).some((v) => (Array.isArray(v) ? v.length > 0 : v != null && v !== false && v !== ""));
  } catch {
    return true;
  }
}

/** Public subset for the storefront. */
/**
 * Whether WhatsApp messages (order updates, reminders, sign-in codes) really go out: the Meta Cloud API with its
 * credentials set, or the mock provider outside production. The storefront promises WhatsApp only then.
 */
export function whatsappLive(env: { ENVIRONMENT?: string; WHATSAPP_PROVIDER?: string; WA_PHONE_NUMBER_ID?: string; WA_ACCESS_TOKEN?: string }) {
  if (env.WHATSAPP_PROVIDER === "meta") return !!(env.WA_PHONE_NUMBER_ID && env.WA_ACCESS_TOKEN);
  return env.WHATSAPP_PROVIDER === "mock" && env.ENVIRONMENT !== "production";
}

export async function publicConfig(
  db: Db,
  env: { RAZORPAY_KEY_ID?: string; TURNSTILE_SITE_KEY?: string; ENVIRONMENT?: string; WHATSAPP_PROVIDER?: string; WA_PHONE_NUMBER_ID?: string; WA_ACCESS_TOKEN?: string },
) {
  const s = await getSettings(db);
  const now = nowIso();
  const { featured_coupon, ...store } = s.store;
  const [zones, offer] = await Promise.all([
    all<{ free: number | null; cod: number }>(db, "SELECT free_delivery_threshold_paise AS free, cod_available AS cod FROM delivery_zones WHERE is_active = 1"),
    featured_coupon.trim()
      ? first<{ code: string; name: string; type: "percent" | "fixed"; value: number; max_discount_paise: number | null; min_order_paise: number; exclude_regulated: number; eligibility: string | null }>(
          db,
          `SELECT code, name, type, value, max_discount_paise, min_order_paise, exclude_regulated, eligibility FROM discount_codes
           WHERE code = ? AND is_active = 1 AND is_automatic = 0 AND (starts_at IS NULL OR starts_at <= ?) AND (ends_at IS NULL OR ends_at > ?)
             AND (usage_limit IS NULL OR used_count < usage_limit)`,
          featured_coupon.trim(), now, now,
        )
      : Promise.resolve(null),
  ]);
  // A summary of what the delivery zones actually offer, for the storefront's top bar.
  const thresholds = zones.map((z) => (z.free == null ? null : Number(z.free)));
  const known = thresholds.filter((t): t is number => t != null);
  const codZones = s.checkout.cod_enabled ? zones.filter((z) => Number(z.cod) === 1).length : 0;
  return {
    store,
    policies: s.policies,
    checkout: {
      cod_enabled: s.checkout.cod_enabled,
      razorpay_enabled: s.checkout.razorpay_enabled && !!env.RAZORPAY_KEY_ID,
      pickup_enabled: s.checkout.pickup_enabled,
      pickup_address: s.checkout.pickup_address,
      max_qty_per_line: s.checkout.max_qty_per_line,
    },
    razorpay_key_id: s.checkout.razorpay_enabled ? env.RAZORPAY_KEY_ID ?? null : null,
    turnstile_site_key: env.TURNSTILE_SITE_KEY ?? null,
    policy_version: s.compliance.policy_version,
    delivery: {
      zones: zones.length,
      /** Lowest free-delivery threshold of any zone, and whether every zone has that same one. */
      free_from_paise: known.length ? Math.min(...known) : null,
      free_everywhere_same: known.length === zones.length && known.length > 0 && known.every((t) => t === known[0]),
      cod: codZones === 0 ? "none" : codZones === zones.length ? "all" : "some",
    },
    whatsapp: whatsappLive(env),
    offer: offer
      ? {
          code: offer.code,
          name: offer.name,
          type: offer.type,
          value: Number(offer.value),
          max_discount_paise: offer.max_discount_paise == null ? null : Number(offer.max_discount_paise),
          min_order_paise: Number(offer.min_order_paise),
          // Medicines excluded and no product/category limits: the code works on all food and supplies.
          food_and_supplies: Number(offer.exclude_regulated) === 1 && !hasLimits(offer.eligibility),
        }
      : null,
  };
}
