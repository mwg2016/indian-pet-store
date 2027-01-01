import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { all, auditStmt, batch, first, systemCtx } from "../lib/context";
import { verifyToken } from "../lib/crypto";
import { AppError, invalid } from "../lib/errors";
import { maskPhone } from "../lib/phone";
import { customerFromSession, customerOrderHistory, requestOtp, revokeCustomerSession, verifyOtp } from "../services/access";
import { PublicListInput, publicFacets, publicGetProduct, publicListProducts, withCategoryPhoto } from "../services/catalog";
import { CONSENT_CATEGORIES, currentConsents, recordConsent } from "../services/customers";
import { lookupPincode } from "../services/delivery";
import { CheckoutInput, checkout, initOnlinePayment, orderLink, publicOrderView } from "../services/orders";
import { verifyCheckoutPayment, VerifyInput } from "../services/payments";
import { buildQuote, publicQuote, QuoteInput } from "../services/pricing";
import { RX_MAX_BYTES, storePrescription } from "../services/prescriptions";
import { recordVisit } from "../services/visitors";
import { publicConfig } from "../services/settings";
import { clientIp, errorResponse, type HonoEnv, isSecure, readJson, verifyTurnstile } from "./util";

/** Public storefront API. Everything here is safe for anonymous callers. */
export const store = new Hono<HonoEnv>();
const CUSTOMER_COOKIE = "ps_customer";

store.onError((e, c) => errorResponse(c, e));

const cache = (c: any, seconds: number) => c.header("Cache-Control", `public, max-age=${seconds}, s-maxage=${seconds}`);

store.get("/config", async (c) => {
  cache(c, 60);
  return c.json(await publicConfig(c.env.DB, c.env));
});

store.get("/categories", async (c) => {
  cache(c, 120);
  const rows = await all<Record<string, unknown>>(c.env.DB, "SELECT id, name, slug, description, image_url, parent_id FROM categories WHERE is_active = 1 ORDER BY sort_order, name");
  return c.json(rows.map(withCategoryPhoto));
});

store.get("/products", async (c) => {
  const input = PublicListInput.parse(c.req.query());
  cache(c, 60);
  return c.json(await publicListProducts(c.env.DB, input));
});

store.get("/facets", async (c) => {
  cache(c, 300);
  return c.json(await publicFacets(c.env.DB));
});

store.get("/products/:slug", async (c) => {
  const p = await publicGetProduct(c.env.DB, c.req.param("slug"));
  if (!p) return c.json({ error: { code: "NOT_FOUND", message: "Product not found" } }, 404);
  cache(c, 60);
  return c.json(p);
});

store.get("/pincode/:pin", async (c) => {
  const z = await lookupPincode(c.env.DB, c.req.param("pin"));
  cache(c, 300);
  return c.json(z);
});

/** Counts a visit from outside the delivery zones by PIN code (totals only). Never fails for the visitor: it is not part of shopping. */
store.post("/visit", async (c) => {
  try {
    await recordVisit(c.env.DB, await readJson<{ pincode?: unknown }>(c, 1024), (c.req.raw as { cf?: Record<string, unknown> }).cf, c.req.header("user-agent"));
  } catch (e) {
    console.error("visit", (e as Error).message);
  }
  return c.body(null, 204);
});

store.post("/cart/quote", async (c) => {
  const input = QuoteInput.parse(await readJson(c));
  const q = await buildQuote(c.env.DB, input, { channel: "web", razorpayConfigured: !!c.env.RAZORPAY_KEY_ID });
  return c.json(publicQuote(q));
});

store.post("/checkout", async (c) => {
  const body = await readJson<Record<string, unknown>>(c);
  const input = CheckoutInput.parse(body);
  if (!(await verifyTurnstile(c.env, input.turnstile_token, clientIp(c)))) throw new AppError("FORBIDDEN", "Please complete the security check");
  const ctx = { ...systemCtx(c.env, "storefront"), ip: clientIp(c), requestId: c.get("requestId") };
  const { order, duplicate } = await checkout(ctx, input);
  let payment: unknown = null;
  let payment_error: string | null = null;
  if (order.payment_method === "razorpay" && order.status === "pending_payment") {
    try {
      payment = await initOnlinePayment(c.env, order.order_number);
    } catch (e) {
      payment_error = (e as Error).message;
    }
  }
  const link = await orderLink(c.env, order.order_number);
  return c.json({ order_number: order.order_number, status: order.status, total_paise: order.total_paise, payment_method: order.payment_method, duplicate, payment, payment_error, order_url: link.replace(c.env.PUBLIC_BASE_URL, "") }, duplicate ? 200 : 201);
});

/** Retry/resume online payment for a pending order (signed order token required). */
store.post("/orders/:number/pay", async (c) => {
  const { t } = await readJson<{ t?: string }>(c);
  const number = c.req.param("number");
  const ok = t ? await verifyToken<{ o: string }>(c.env.APP_SECRET, t, "order") : null;
  if (!ok || ok.o !== number) throw new AppError("UNAUTHORIZED", "This link is invalid or has expired");
  return c.json(await initOnlinePayment(c.env, number));
});

store.post("/payments/razorpay/verify", async (c) => {
  const input = VerifyInput.parse(await readJson(c));
  const r = await verifyCheckoutPayment(c.env, input);
  return c.json(r);
});

/** Order tracking via signed, expiring link (or a verified customer session that owns the order). */
/** Order pages open with a signed link (?t=) or the verified customer's session. */
async function requireOrderAccess(c: any, number: string): Promise<void> {
  const t = c.req.query("t");
  if (t) {
    const p = await verifyToken<{ o: string }>(c.env.APP_SECRET, t, "order");
    if (p && p.o === number) return;
  }
  const customer = await customerFromSession(c.env, getCookie(c, CUSTOMER_COOKIE));
  if (customer && (await first(c.env.DB, "SELECT 1 FROM orders WHERE order_number = ? AND customer_id = ?", number, customer.id))) return;
  throw new AppError("UNAUTHORIZED", "This order link is invalid or has expired. Verify your phone number to see your orders.");
}

store.get("/orders/:number", async (c) => {
  const number = c.req.param("number");
  await requireOrderAccess(c, number);
  const view = await publicOrderView(c.env, number);
  if (!view) throw new AppError("NOT_FOUND", "Order not found");
  c.header("Cache-Control", "private, no-store");
  return c.json(view);
});

// ── Prescription upload (stored privately in D1; only rx reviewers can open it) ──
store.post("/orders/:number/prescription", async (c) => {
  const number = c.req.param("number");
  await requireOrderAccess(c, number);
  if (Number(c.req.header("content-length") ?? 0) > RX_MAX_BYTES + 64 * 1024) throw invalid("File is too large. The limit is 5 MB.");
  const o = await first<{ id: number }>(c.env.DB, "SELECT id FROM orders WHERE order_number = ?", number);
  if (!o) throw new AppError("NOT_FOUND", "Order not found");
  const form = await c.req.formData();
  const ctx = { ...systemCtx(c.env, "storefront"), actor: { type: "customer" as const, id: null, label: `customer (order ${number})` }, ip: clientIp(c), requestId: c.get("requestId") };
  return c.json(await storePrescription(ctx, o.id, form.get("file"), "customer"));
});

// ── Phone verification (WhatsApp OTP) for private order history ──
store.post("/otp/request", async (c) => {
  const body = await readJson<{ phone?: string; turnstile_token?: string }>(c);
  if (!(await verifyTurnstile(c.env, body.turnstile_token, clientIp(c)))) throw new AppError("FORBIDDEN", "Please complete the security check");
  return c.json(await requestOtp(c.env, String(body.phone ?? ""), clientIp(c)));
});

store.post("/otp/verify", async (c) => {
  const body = await readJson<{ phone?: string; code?: string }>(c);
  const s = await verifyOtp(c.env, String(body.phone ?? ""), String(body.code ?? ""));
  setCookie(c, CUSTOMER_COOKIE, s.token, { httpOnly: true, secure: isSecure(c), sameSite: "Lax", path: "/api/store", maxAge: 7 * 24 * 3600 });
  return c.json({ verified: true });
});

store.get("/me", async (c) => {
  const customer = await customerFromSession(c.env, getCookie(c, CUSTOMER_COOKIE));
  if (!customer) return c.json({ customer: null });
  c.header("Cache-Control", "private, no-store");
  const orders = await customerOrderHistory(c.env, customer.id);
  const withLinks = await Promise.all((orders as any[]).map(async (o) => ({ ...o, order_url: (await orderLink(c.env, o.order_number)).replace(c.env.PUBLIC_BASE_URL, "") })));
  return c.json({ customer: { name: customer.name, phone: maskPhone(customer.phone_e164) }, orders: withLinks, consents: await currentConsents(c.env.DB, customer.id) });
});

store.post("/me/logout", async (c) => {
  const t = getCookie(c, CUSTOMER_COOKIE);
  if (t) await revokeCustomerSession(c.env, t);
  deleteCookie(c, CUSTOMER_COOKIE, { path: "/api/store" });
  return c.json({ ok: true });
});

// ── Notification preferences (signed link from WhatsApp messages, or verified session) ──
async function prefsCustomer(c: any): Promise<number> {
  const t = c.req.query("t");
  if (t) {
    const p = await verifyToken<{ c: number }>(c.env.APP_SECRET, t, "prefs");
    if (p) return p.c;
  }
  const customer = await customerFromSession(c.env, getCookie(c, CUSTOMER_COOKIE));
  if (customer) return customer.id;
  throw new AppError("UNAUTHORIZED", "This preferences link is invalid or has expired");
}

store.get("/preferences", async (c) => {
  const customerId = await prefsCustomer(c);
  const cust = await first<{ name: string }>(c.env.DB, "SELECT name FROM customers WHERE id = ? AND status = 'active'", customerId);
  if (!cust) throw new AppError("NOT_FOUND", "Not found");
  c.header("Cache-Control", "private, no-store");
  // Only a first name is shown: the page reveals nothing sensitive even if a link is forwarded.
  return c.json({ first_name: cust.name.split(" ")[0], consents: await currentConsents(c.env.DB, customerId) });
});

const PrefsBody = z.object({ order_updates: z.boolean().optional(), reminders: z.boolean().optional(), marketing: z.boolean().optional() });

store.post("/preferences", async (c) => {
  const customerId = await prefsCustomer(c);
  const body = PrefsBody.parse(await readJson(c));
  const current = await currentConsents(c.env.DB, customerId);
  const changes: Record<string, boolean> = {};
  for (const k of CONSENT_CATEGORIES) if (body[k] !== undefined && body[k] !== current[k]) changes[k] = body[k]!;
  if (!Object.keys(changes).length) return c.json({ consents: current, changed: false });
  const ctx = { ...systemCtx(c.env, "storefront"), actor: { type: "customer" as const, id: String(customerId), label: `customer:${customerId}` }, ip: clientIp(c) };
  const stmts = await recordConsent(ctx, customerId, changes, "preference_link", "Customer changed toggles on the preferences page");
  stmts.push(auditStmt(ctx, { action: "customer.preferences", resourceType: "customer", resourceId: customerId, after: changes }));
  await batch(c.env.DB, stmts);
  return c.json({ consents: await currentConsents(c.env.DB, customerId), changed: true });
});

store.all("*", () => {
  throw invalid("Unknown endpoint");
});
