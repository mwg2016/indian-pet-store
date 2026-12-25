import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Env } from "../env";
import { audit, type Ctx, first, permsForRole, requirePerm } from "../lib/context";
import { readPrescription, storePrescription } from "../services/prescriptions";
import { randomCode, safeEqual, sha256Hex } from "../lib/crypto";
import { AppError } from "../lib/errors";
import { putGithubFile } from "../lib/github";
import { PHOTO_REPO, photoKey } from "../../shared/photos";
import { nowIso } from "../lib/time";
import { OPS, runOp } from "../ops";
import { changeOwnPassword, createSession, loadSession, passwordLogin, revokeSession, setStaffPassword, type StaffUser, userForEmail, verifyAccessJwt } from "../services/auth";
import { addProductImage } from "../services/catalog";
import { exportCsv, importCustomers, importProducts } from "../services/importexport";
import { getOrder } from "../services/orders";
import { getSettings } from "../services/settings";
import { clientIp, errorResponse, type HonoEnv, isSecure, originAllowed, readJson } from "./util";

export const ADMIN_COOKIE = "ps_admin";

/** Resolve the signed-in staff member: session cookie, else a valid Cloudflare Access JWT (creates a session). */
export async function authenticateStaff(c: any): Promise<{ user: StaffUser; csrf: string } | null> {
  const env = c.env as Env;
  const s = await loadSession(env, getCookie(c, ADMIN_COOKIE));
  if (s) return { user: s.user, csrf: s.csrf };
  const jwt = c.req.header("cf-access-jwt-assertion") ?? getCookie(c, "CF_Authorization");
  if (!jwt) return null;
  const claims = await verifyAccessJwt(env, jwt);
  if (!claims) return null;
  const user = await userForEmail(env, claims.email);
  if (!user) return null;
  const session = await createSession(env, user, "cloudflare_access", clientIp(c), c.req.header("user-agent") ?? null);
  setCookie(c, ADMIN_COOKIE, session.token, { httpOnly: true, secure: isSecure(c), sameSite: "Strict", path: "/", maxAge: session.maxAge });
  return { user, csrf: session.csrf };
}

export function staffCtx(c: any, user: StaffUser): Ctx {
  return {
    env: c.env,
    db: c.env.DB,
    actor: { type: "user", id: String(user.id), label: user.email, userId: user.id, role: user.role },
    source: "admin",
    requestId: c.get("requestId"),
    ip: clientIp(c),
    perms: permsForRole(user.role),
    waitUntil: (p) => c.executionCtx.waitUntil(p),
  };
}

export const admin = new Hono<HonoEnv & { Variables: { user: StaffUser; ctx: Ctx } }>();
admin.onError((e, c) => errorResponse(c, e));

// ── Auth endpoints (no session required) ──
admin.get("/auth/session", async (c) => {
  c.header("Cache-Control", "no-store");
  const auth = await authenticateStaff(c);
  if (!auth) return c.json({ user: null, login: { cloudflare_access: !!c.env.CF_ACCESS_TEAM_DOMAIN, password: true } }, 401);
  return c.json({ user: auth.user, csrf: auth.csrf, permissions: [...permsForRole(auth.user.role)], environment: c.env.ENVIRONMENT });
});

/** Email + password sign-in. Same-origin only, so another site can't sign a browser in to its own account. */
admin.post("/auth/login", async (c) => {
  if (!c.req.header("origin") || !originAllowed(c, c.req.header("origin"))) throw new AppError("FORBIDDEN", "Cross-origin request refused");
  const { email, password } = await readJson<{ email?: unknown; password?: unknown }>(c, 4096);
  const user = await passwordLogin(c.env, email, password, clientIp(c));
  const s = await createSession(c.env, user, "password", clientIp(c), c.req.header("user-agent") ?? null);
  setCookie(c, ADMIN_COOKIE, s.token, { httpOnly: true, secure: isSecure(c), sameSite: "Strict", path: "/", maxAge: s.maxAge });
  c.header("Cache-Control", "no-store");
  return c.json({ user, csrf: s.csrf });
});

admin.post("/auth/logout", async (c) => {
  const t = getCookie(c, ADMIN_COOKIE);
  if (t) await revokeSession(c.env, t);
  deleteCookie(c, ADMIN_COOKIE, { path: "/" });
  return c.json({ ok: true });
});

// ── Everything below requires a staff session; mutations also need the CSRF header + same origin ──
admin.use("*", async (c, next) => {
  const auth = await authenticateStaff(c);
  if (!auth) throw new AppError("UNAUTHORIZED", "Please sign in");
  if (c.req.method !== "GET" && c.req.method !== "HEAD") {
    const token = c.req.header("x-csrf-token") ?? "";
    if (!safeEqual(token, auth.csrf)) throw new AppError("FORBIDDEN", "Invalid CSRF token; reload the page");
    const origin = c.req.header("origin");
    if (!originAllowed(c, origin)) throw new AppError("FORBIDDEN", "Cross-origin request refused");
  }
  c.set("user", auth.user);
  c.set("ctx", staffCtx(c, auth.user));
  c.header("Cache-Control", "no-store");
  await next();
});

/** The signed-in person changes their own password (their other sessions are signed out). */
admin.post("/auth/password", async (c) => {
  const { current, password } = await readJson<{ current?: unknown; password?: unknown }>(c, 4096);
  const token = getCookie(c, ADMIN_COOKIE);
  return c.json({ result: await changeOwnPassword(c.get("ctx"), token ? await sha256Hex(token) : "", current, password) });
});

/** The owner sets or resets another staff member's password. Kept out of the operations registry, so it never reaches AI clients. */
admin.post("/users/:id/password", async (c) => {
  const { password } = await readJson<{ password?: unknown }>(c, 4096);
  return c.json({ result: await setStaffPassword(c.get("ctx"), Number(c.req.param("id")), password) });
});

admin.get("/ops", (c) => {
  return c.json(Object.entries(OPS).map(([name, d]) => ({ name, title: d.title, domain: d.domain, write: d.write, mcp: d.mcp !== false })));
});

admin.post("/op/:name", async (c) => {
  const input = await readJson(c, 512 * 1024);
  const result = await runOp(c.get("ctx"), c.req.param("name"), input);
  return c.json({ result: result ?? null });
});

// Product images → GitHub images repository (lib/github.ts); the database keeps the link. Compressed in the
// browser before upload; Workers never resize images.
const IMAGE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/avif": "avif" };

/** The uploaded picture of a multipart form, checked; `name` is its new file name without the extension. */
async function uploadedImage(form: FormData, name: string) {
  const file = form.get("file");
  if (!(file instanceof File)) throw new AppError("VALIDATION_ERROR", "Attach an image file");
  const ext = IMAGE_TYPES[file.type];
  if (!ext) throw new AppError("VALIDATION_ERROR", "Use JPEG, PNG, WebP or AVIF");
  if (file.size > 1.5 * 1024 * 1024) throw new AppError("VALIDATION_ERROR", "Image too large (max 1.5 MB after compression)");
  return { key: `${name}.${ext}`, data: new Uint8Array(await file.arrayBuffer()), contentType: file.type };
}
const uniqueName = () => `${Date.now().toString(36)}-${randomCode(6).toLowerCase()}`;

admin.post("/products/:id/images", async (c) => {
  const ctx = c.get("ctx");
  requirePerm(ctx, "catalog:write");
  const productId = Number(c.req.param("id"));
  if (!(await first(c.env.DB, "SELECT 1 FROM products WHERE id = ?", productId))) throw new AppError("NOT_FOUND", "Product not found");
  const form = await c.req.formData();
  const image = await uploadedImage(form, `${PHOTO_REPO.folder}/${productId}/${uniqueName()}`);
  const images = await addProductImage(ctx, productId, image, String(form.get("alt") ?? "") || undefined);
  return c.json({ result: images });
});

// Pictures inside a product description (the editor's image button). Uploaded to GitHub like product photos,
// but they are not gallery photos: the description's HTML holds the link.
admin.post("/products/:id/description-images", async (c) => {
  const ctx = c.get("ctx");
  requirePerm(ctx, "catalog:write");
  const productId = Number(c.req.param("id"));
  if (!(await first(c.env.DB, "SELECT 1 FROM products WHERE id = ?", productId))) throw new AppError("NOT_FOUND", "Product not found");
  const image = await uploadedImage(await c.req.formData(), `${PHOTO_REPO.folder}/${productId}/d-${uniqueName()}`);
  const gh = await putGithubFile(c.env, image.key, image.data, `Add description picture for product ${productId}`);
  await audit(ctx, { action: "product.description_image_add", resourceType: "product", resourceId: productId, after: { url: photoKey(gh.url) } });
  return c.json({ result: { url: gh.url } });
});

// A category's photo (the home page's "Shop by category" tile). The Categories screen uploads it when staff
// press Save, then saves the category with the returned link (stored short by manage_category).
admin.post("/categories/images", async (c) => {
  const ctx = c.get("ctx");
  requirePerm(ctx, "catalog:write");
  const image = await uploadedImage(await c.req.formData(), `${PHOTO_REPO.folder}/categories/${uniqueName()}`);
  const gh = await putGithubFile(c.env, image.key, image.data, "Add category photo");
  await audit(ctx, { action: "category.image_add", resourceType: "category", after: { url: photoKey(gh.url) } });
  return c.json({ result: { url: gh.url } });
});

admin.get("/export/:kind", async (c) => {
  const ctx = c.get("ctx");
  const kind = c.req.param("kind").replace(/\.csv$/, "");
  const csv = await exportCsv(ctx, kind, c.req.query());
  await audit(ctx, { action: `export.${kind}`, resourceType: "export", detail: JSON.stringify(c.req.query()) });
  return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${kind}-${nowIso().slice(0, 10)}.csv"`, "Cache-Control": "no-store" } });
});

admin.post("/import/:kind", async (c) => {
  const ctx = c.get("ctx");
  const { csv, mode } = await readJson<{ csv?: string; mode?: "preview" | "apply" }>(c, 2 * 1024 * 1024);
  if (!csv) throw new AppError("VALIDATION_ERROR", "Paste or upload CSV content");
  const m = mode === "apply" ? "apply" : "preview";
  const kind = c.req.param("kind");
  const result = kind === "products" ? await importProducts(ctx, csv, m) : kind === "customers" ? await importCustomers(ctx, csv, m) : null;
  if (!result) throw new AppError("NOT_FOUND", "Unknown import");
  return c.json({ result });
});

// Prescription files live in the private bucket; every view is audit-logged.
admin.post("/orders/:id/prescription", async (c) => {
  const ctx = c.get("ctx");
  requirePerm(ctx, "orders:write");
  const form = await c.req.formData();
  return c.json({ result: await storePrescription(ctx, Number(c.req.param("id")), form.get("file"), ctx.actor.label) });
});

admin.get("/prescriptions/:id", async (c) => {
  const rx = await readPrescription(c.get("ctx"), Number(c.req.param("id")));
  return new Response(rx.data, { headers: { "Content-Type": rx.content_type, "Cache-Control": "private, no-store", "Content-Disposition": "inline", "X-Content-Type-Options": "nosniff" } });
});

admin.get("/orders/:id/invoice", async (c) => {
  const ctx = c.get("ctx");
  requirePerm(ctx, "orders:read");
  // A tax invoice must carry the buyer's full name, phone and address, so any order viewer may print it (access is audited).
  const o: any = await getOrder({ ...ctx, perms: new Set([...ctx.perms, "customers:pii"]) }, { order_id: Number(c.req.param("id")) });
  await audit(ctx, { action: "order.invoice_view", resourceType: "order", resourceId: o.order_number });
  const s = await getSettings(c.env.DB);
  const rs = (p: number) => `₹${(p / 100).toFixed(2)}`;
  const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
  const addr = o.shipping_address;
  const rows = (o.items as any[]).map((i) => `<tr><td>${esc(i.product_name)}<br><small>${esc(i.variant_title)} · ${esc(i.sku)}${i.hsn_code ? ` · HSN ${esc(i.hsn_code)}` : ""}</small></td><td>${i.quantity}</td><td>${rs(i.unit_price_paise)}</td><td>${rs(i.line_discount_paise)}</td><td>${(i.tax_rate_bp / 100).toFixed(1)}%<br><small>${rs(i.line_tax_paise)}</small></td><td>${rs(i.line_total_paise)}</td></tr>`).join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Invoice ${esc(o.order_number)}</title>
<style>body{font:14px system-ui,sans-serif;max-width:800px;margin:24px auto;color:#111}h1{font-size:20px;margin:0}table{width:100%;border-collapse:collapse;margin:16px 0}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left;vertical-align:top}th{background:#f6f6f6}.r{text-align:right}.muted{color:#666}.tot td{border:none;padding:2px 6px}@media print{button{display:none}}</style></head>
<body><button onclick="print()">Print</button>
<div style="display:flex;justify-content:space-between;margin-top:12px"><div><h1>${esc(s.store.name)}</h1><div class="muted">${esc(s.store.address)}<br>${esc(s.store.phone)}${s.store.gstin ? `<br>GSTIN: ${esc(s.store.gstin)}` : ""}</div></div>
<div class="r"><strong>${o.payment_status === "paid" ? "Tax Invoice" : "Order Receipt"}</strong><br>${esc(o.order_number)}<br>${new Date(o.placed_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })}</div></div>
<p><strong>Bill to:</strong> ${esc(o.customer_name)} · ${esc(o.customer_phone)}${addr ? `<br>${esc(addr.line1)}${addr.line2 ? ", " + esc(addr.line2) : ""}, ${esc(addr.city)}, ${esc(addr.state)} ${esc(addr.pincode)}` : "<br>Store pickup"}</p>
<table><tr><th>Item</th><th>Qty</th><th>Rate</th><th>Discount</th><th>GST (incl.)</th><th>Amount</th></tr>${rows}</table>
<table class="tot" style="width:auto;margin-left:auto"><tr><td>Subtotal</td><td class="r">${rs(o.subtotal_paise)}</td></tr><tr><td>Discount</td><td class="r">−${rs(o.discount_paise)}</td></tr>
<tr><td>Delivery</td><td class="r">${rs(o.delivery_fee_paise)}</td></tr><tr><td><strong>Total</strong></td><td class="r"><strong>${rs(o.total_paise)}</strong></td></tr>
<tr><td class="muted">GST included</td><td class="r muted">${rs(o.tax_paise)}</td></tr><tr><td>Paid (${esc(o.payment_method)})</td><td class="r">${rs(o.amount_paid_paise)}</td></tr>
${o.amount_refunded_paise ? `<tr><td>Refunded</td><td class="r">${rs(o.amount_refunded_paise)}</td></tr>` : ""}</table>
<p class="muted">Prices include GST. Tax treatment and invoice format must be confirmed by the store's accountant before launch.</p></body></html>`;
  return c.html(html);
});

admin.all("*", () => {
  throw new AppError("NOT_FOUND", "Unknown admin endpoint");
});
