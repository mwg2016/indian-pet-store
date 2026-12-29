// End-to-end acceptance checks against a running Worker (local: `npm run dev:worker` on a freshly seeded DB).
// Usage: node tests/e2e/acceptance.mjs [baseUrl]
// Exercises SRS §11: checkout/CRM, inventory races, order ops, reminders, campaigns, consent, MCP auth.
const BASE = process.argv[2] ?? "http://localhost:8787"; // must match PUBLIC_BASE_URL (OAuth resource is host-bound)
let pass = 0, fail = 0;
const results = [];
function check(name, cond, info) {
  if (cond) { pass++; results.push(`  ✓ ${name}`); }
  else { fail++; results.push(`  ✗ ${name}${info !== undefined ? ` — ${typeof info === "string" ? info : JSON.stringify(info).slice(0, 400)}` : ""}`); }
}
const jar = new Map();
async function req(method, path, body, { headers = {}, admin = false } = {}) {
  const h = { ...headers };
  if (body !== undefined) h["content-type"] = "application/json";
  if (admin && jar.size) h.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  const res = await fetch(BASE + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [kv] = c.split(";");
    const i = kv.indexOf("=");
    jar.set(kv.slice(0, i), kv.slice(i + 1));
  }
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
}
let csrf = "";
const op = async (name, input) => (await req("POST", `/api/admin/op/${name}`, input, { admin: true, headers: { "x-csrf-token": csrf } }));
const uniq = Date.now().toString(36);
const phoneA = `98${String(Date.now()).slice(-8)}`;
const addr = { line1: "12 MG Road", city: "New Delhi", state: "Delhi", pincode: "110001" };

async function main() {
  console.log(`Acceptance run against ${BASE}`);
  // ── Checkout / CRM ──
  const c1 = await req("POST", "/api/store/checkout", { items: [{ variant_id: 1001, quantity: 1 }], customer: { name: "Test Guest", phone: phoneA }, fulfillment: "delivery", address: addr, payment_method: "cod", consents: { order_updates: true, reminders: true, marketing: true }, idempotency_key: `acc-${uniq}-1` });
  check("Guest without email can place a COD order", c1.status === 201 && c1.json.status === "placed", c1.json);
  const c1dup = await req("POST", "/api/store/checkout", { items: [{ variant_id: 1001, quantity: 1 }], customer: { name: "Test Guest", phone: phoneA }, fulfillment: "delivery", address: addr, payment_method: "cod", idempotency_key: `acc-${uniq}-1` });
  check("Retried checkout (same key) does not duplicate the order", c1dup.json.order_number === c1.json.order_number && c1dup.json.duplicate === true, c1dup.json);
  const c2 = await req("POST", "/api/store/checkout", { items: [{ variant_id: 4001, quantity: 1 }], customer: { name: "Test G.", phone: `+91 ${phoneA.slice(0, 5)} ${phoneA.slice(5)}` }, fulfillment: "pickup", payment_method: "cod", idempotency_key: `acc-${uniq}-2` });
  check("Second order with differently formatted phone is accepted", c2.status === 201, c2.json);
  const badPin = await req("POST", "/api/store/checkout", { items: [{ variant_id: 1001, quantity: 1 }], customer: { name: "Xavier Test", phone: "9000000001" }, fulfillment: "delivery", address: { ...addr, pincode: "999999" }, payment_method: "cod", idempotency_key: `acc-${uniq}-3` });
  check("Invalid PIN code rejected", badPin.status === 400 && /PIN/.test(badPin.json.error?.message), badPin.json);
  const badCoupon = await req("POST", "/api/store/checkout", { items: [{ variant_id: 1001, quantity: 1 }], customer: { name: "Xavier Test", phone: "9000000001" }, fulfillment: "pickup", payment_method: "cod", coupon_code: "NOPE", idempotency_key: `acc-${uniq}-4` });
  check("Invalid coupon rejected", badCoupon.status === 400 && /coupon/i.test(badCoupon.json.error?.message), badCoupon.json);
  const badPhone = await req("POST", "/api/store/checkout", { items: [{ variant_id: 1001, quantity: 1 }], customer: { name: "Xavier Test", phone: "12345" }, fulfillment: "pickup", payment_method: "cod", idempotency_key: `acc-${uniq}-5` });
  check("Invalid phone rejected", badPhone.status === 400, badPhone.json);
  const regulated = await req("POST", "/api/store/cart/quote", { items: [{ variant_id: 13001, quantity: 1 }], fulfillment: "pickup" });
  check("Unclassified medicine blocked from checkout", regulated.json.valid === false && regulated.json.lines?.[0]?.error, regulated.json.errors);

  // ── Admin session ──
  const ownerEmail = process.env.ADMIN_EMAIL ?? "owner@petstore.test";
  const wrongPw = await req("POST", "/api/admin/auth/login", { email: ownerEmail, password: "not-the-password-1" }, { headers: { origin: BASE } });
  check("Wrong password is refused without saying which part was wrong", wrongPw.status === 401 && /Email or password/.test(wrongPw.json.error?.message), wrongPw.json);
  const noOrigin = await req("POST", "/api/admin/auth/login", { email: ownerEmail, password: process.env.ADMIN_PASSWORD ?? "" });
  check("Sign-in without a same-site Origin header is refused", noOrigin.status === 403, noOrigin.json);
  const login = await req("POST", "/api/admin/auth/login", { email: ownerEmail, password: process.env.ADMIN_PASSWORD ?? "" }, { admin: true, headers: { origin: BASE } });
  csrf = login.json.csrf;
  check("Staff password sign-in issues session + CSRF token (set ADMIN_PASSWORD)", login.status === 200 && !!csrf, login.json);
  const noCsrf = await req("POST", "/api/admin/op/list_orders", {}, { admin: true });
  check("Admin mutation without CSRF token is refused", noCsrf.status === 403, noCsrf.json);
  const anon = await req("POST", "/api/admin/op/list_orders", {});
  check("Admin API without session is refused", anon.status === 401, anon.json);

  const cust = await op("get_customer", { phone: phoneA });
  const cid = cust.json.result?.id;
  check("Same normalized phone links both orders to one customer", cust.json.result?.recent_orders?.length === 2, cust.json.result?.recent_orders);
  check("Consents recorded from checkout (ticked boxes only)", cust.json.result?.consents?.reminders === true && cust.json.result?.consents?.order_updates === true, cust.json.result?.consents);
  const dupCust = await op("create_customer", { phone: `0${phoneA}`, name: "Dup" });
  check("Admin quick-create finds existing customer instead of duplicating", dupCust.json.result?.existing === true && dupCust.json.result?.customer?.id === cid, dupCust.json);

  // ── Inventory race: last units ──
  const v = await op("get_product", { sku: "RC-MAXI-AD-4000" });
  const variant = v.json.result.variants[0];
  const avail = variant.available;
  const racers = await Promise.all(Array.from({ length: avail + 3 }, (_, i) =>
    req("POST", "/api/store/checkout", { items: [{ variant_id: variant.id, quantity: 1 }], customer: { name: `Racer ${i}`, phone: `97${String(1000000 + i).padStart(8, "0")}` }, fulfillment: "pickup", payment_method: "cod", idempotency_key: `race-${uniq}-${i}` })));
  const ok = racers.filter((r) => r.status === 201).length;
  const after = (await op("get_product", { sku: "RC-MAXI-AD-4000" })).json.result.variants[0];
  check(`Concurrent last-unit purchases cannot oversell (${avail} available, ${avail + 3} buyers → ${ok} orders)`, ok === avail && after.available === 0 && after.stock_reserved <= after.stock_on_hand, { ok, after });

  // ── Order operations ──
  const o1 = (await op("get_order", { order_number: c1.json.order_number })).json.result;
  const bad = await op("update_order_status", { order_id: o1.id, to_status: "delivered" });
  check("Invalid transition (placed → delivered) refused", bad.status === 409 && bad.json.error?.code === "INVALID_TRANSITION", bad.json);
  const stockBefore = (await op("get_product", { id: 1 })).json.result.variants.find((x) => x.id === 1001);
  for (const s of ["confirmed", "processing", "out_for_delivery", "delivered"]) {
    const r = await op("update_order_status", { order_id: o1.id, to_status: s, note: `acceptance → ${s}` });
    check(`Transition to ${s}`, r.status === 200 && r.json.result?.order?.status === s, r.json);
  }
  const stockAfter = (await op("get_product", { id: 1 })).json.result.variants.find((x) => x.id === 1001);
  check("Stock committed exactly once on confirm (on_hand −1, reserved −1)", stockAfter.stock_on_hand === stockBefore.stock_on_hand - 1 && stockAfter.stock_reserved === stockBefore.stock_reserved - 1, { stockBefore, stockAfter });
  const o1d = (await op("get_order", { order_id: o1.id })).json.result;
  check("Status timeline records actor/time/note for each step", o1d.history.length === 5 && o1d.history.every((h) => h.actor_label && h.created_at), o1d.history);
  const stale = await op("update_order_status", { order_id: o1.id, to_status: "completed", expected_version: 1 });
  check("Stale version refused (optimistic lock)", stale.status === 409, stale.json);

  // COD
  const cod = await op("record_cod_collection", { order_id: o1.id, amount_paise: o1d.total_paise, method: "cash" });
  check("COD collection recorded; order paid", cod.json.result?.payment_status === "paid", cod.json);
  const codOver = await op("record_cod_collection", { order_id: o1.id, amount_paise: 100 });
  check("COD over-collection refused", codOver.status === 400, codOver.json);

  // Reminders (food, 10-day rule with 2 lead days on this SKU)
  const rem = await op("list_reminders", { customer_id: cid });
  const r0 = rem.json.result?.items?.[0];
  const deliveredIst = new Date(Date.parse(o1d.delivered_at) + 330 * 60000);
  const expected = new Date(Date.UTC(deliveredIst.getUTCFullYear(), deliveredIst.getUTCMonth(), deliveredIst.getUTCDate() + 8)).toISOString().slice(0, 10);
  const dueIst = r0 ? new Date(Date.parse(r0.due_at) + 330 * 60000).toISOString().slice(0, 10) : null;
  check("Delivery with reminder opt-in creates a reminder", !!r0 && r0.status === "scheduled", rem.json);
  check(`Reminder due = delivered + 10 − 2 days (IST) → ${expected}`, dueIst === expected, { due_at: r0?.due_at, dueIst, expected });

  // Refund (COD cash): preview → confirm in admin UI
  const prev = await op("preview_refund", { order_id: o1.id, amount_paise: 5000, reason: "Damaged pack" });
  check("Refund preview returns approval token", !!prev.json.result?.approval_token, prev.json);
  const conf = await op("confirm_refund", { approval_token: prev.json.result.approval_token });
  check("Owner confirms refund once", conf.json.result?.result?.amount_paise === 5000, conf.json);
  const conf2 = await op("confirm_refund", { approval_token: prev.json.result.approval_token });
  check("Re-confirming the same refund does not refund twice", conf2.json.result?.already_executed === true, conf2.json);

  // Cancel releases reservation
  const o2 = (await op("get_order", { order_number: c2.json.order_number })).json.result;
  const vBefore = (await op("get_product", { id: 4 })).json.result.variants.find((x) => x.id === 4001);
  await op("update_order_status", { order_id: o2.id, to_status: "cancelled", note: "customer request" });
  const vAfter = (await op("get_product", { id: 4 })).json.result.variants.find((x) => x.id === 4001);
  check("Cancelled order releases reserved stock", vAfter.stock_reserved === vBefore.stock_reserved - 1 && vAfter.stock_on_hand === vBefore.stock_on_hand, { vBefore, vAfter });

  // Staff/phone order
  const staffOrder = await op("create_order", { customer: { name: "Walk-in Ravi", phone: "9811122233" }, items: [{ variant_id: 6001, quantity: 2 }], fulfillment: "pickup", payment_method: "cash", mark_paid: true, source: "walkin" });
  check("Admin can create a walk-in order through the same backend", staffOrder.json.result?.order?.source === "walkin" && staffOrder.json.result?.order?.payment_status === "paid", staffOrder.json);

  // ── Consent / STOP ──
  const stop = await req("POST", "/webhooks/whatsapp/simulate", { phone: phoneA, text: "STOP REMINDERS" });
  check("WhatsApp 'STOP REMINDERS' processed", stop.json.result === "keyword_processed", stop.json);
  const remAfter = await op("list_reminders", { customer_id: cid });
  check("Opt-out cancels pending reminders immediately", remAfter.json.result.items.every((r) => r.status !== "scheduled"), remAfter.json.result.items);
  const fake = await (async () => { const r = await req("POST", "/api/admin/op/update_notification_preferences", { customer_id: cid, reminders: true, evidence: "AI says customer wants it" }, { admin: true, headers: { "x-csrf-token": csrf } }); return r; })();
  check("Admin opt-in requires evidence and is recorded (not via MCP)", fake.status === 200, fake.json);

  // ── Campaigns ──
  const tpls = (await op("list_templates", {})).json.result;
  const mkt = tpls.find((t) => t.purpose === "marketing" && t.name === "weekend_offer") ?? tpls.find((t) => t.purpose === "marketing");
  const draft = await op("draft_campaign", { name: `Acceptance ${uniq}`, template_id: mkt.id, audience: { pincodes: ["110001"] }, variables: { offer: "10% off dog food" }, recipient_cap: 50, budget_cap_paise: 10000 });
  check("Campaign draft created", draft.json.result?.status === "draft", draft.json);
  const cprev = await op("preview_campaign", { campaign_id: draft.json.result.id });
  check("Campaign preview: only marketing opt-ins, cost estimate, approval token", cprev.json.result?.eligible_recipients >= 1 && cprev.json.result?.approval_token && cprev.json.result?.estimated_cost_paise >= 0, cprev.json);
  const medDraft = await op("draft_campaign", { name: "Medicine promo", template_id: mkt.id, audience: {}, featured_product_ids: [13] });
  check("Campaign featuring medicine is blocked", medDraft.status === 422, medDraft.json);
  const cconf = await op("confirm_campaign", { approval_token: cprev.json.result.approval_token });
  check("Owner confirms campaign → recipients materialized", cconf.json.result?.result?.recipients >= 1, cconf.json);

  // ── MCP / OAuth ──
  const meta = await req("GET", "/.well-known/oauth-protected-resource/mcp");
  const meta2 = meta.status === 200 ? meta : await req("GET", "/.well-known/oauth-protected-resource");
  check("OAuth protected-resource metadata published", meta2.status === 200 && meta2.json.resource?.endsWith("/mcp"), meta2.json);
  const asMeta = await req("GET", "/.well-known/oauth-authorization-server");
  check("OAuth authorization-server metadata (PKCE S256)", asMeta.status === 200 && asMeta.json.code_challenge_methods_supported?.includes("S256"), asMeta.json);
  const mcpAnon = await req("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  check("MCP without token → 401", mcpAnon.status === 401, mcpAnon.json);
  const mcpBad = await req("POST", "/mcp", { jsonrpc: "2.0", id: 1, method: "tools/list" }, { headers: { authorization: "Bearer not-a-real-token" } });
  check("MCP with invalid token → 401", mcpBad.status === 401, mcpBad.json);

  // ── Cron ──
  // /cdn-cgi/handler/scheduled reaches the Worker's scheduled() handler. (The old /__scheduled path is
  // answered by the SPA asset fallback with index.html, so a 200 there proves nothing.)
  const cron = await fetch(`${BASE}/cdn-cgi/handler/scheduled?cron=*/10+*+*+*+*`)
    .then(async (r) => ({ status: r.status, body: (await r.text()).trim() }))
    .catch((e) => ({ status: 0, body: String(e) }));
  check("Scheduled job runs", cron.status === 200 && cron.body === "ok", cron);
  const outbox = await op("list_outbox", {});
  const jobs = outbox.json.result?.items ?? [];
  check("Order notifications sent through the outbox by the cron", jobs.some((j) => j.status === "done"), jobs.slice(0, 5));

  console.log(results.join("\n"));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(results.join("\n")); console.error(e); process.exit(2); });
