// End-to-end MCP checks: OAuth 2.1 (dynamic registration + PKCE S256 + staff consent), Streamable HTTP JSON-RPC,
// role ∩ scope enforcement, PII masking, human approval for refunds, idempotency, audit and revocation.
// Usage: node tests/e2e/mcp.mjs [baseUrl]   (Worker running with a seeded DB; ADMIN_PASSWORD = the owner's password)
import { createHash, randomBytes } from "node:crypto";

const BASE = process.argv[2] ?? "http://localhost:8787";
let pass = 0, fail = 0;
const out = [];
function check(name, cond, info) {
  if (cond) { pass++; out.push(`  ✓ ${name}`); }
  else { fail++; out.push(`  ✗ ${name}${info !== undefined ? ` — ${typeof info === "string" ? info.slice(0, 400) : JSON.stringify(info).slice(0, 400)}` : ""}`); }
}

const jar = new Map();
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
async function http(method, path, { body, form, headers = {}, cookies = true } = {}) {
  const h = { ...headers };
  if (cookies && jar.size) h.cookie = cookieHeader();
  let payload;
  if (form) { payload = new URLSearchParams(form); h["content-type"] = "application/x-www-form-urlencoded"; }
  else if (body !== undefined) { payload = JSON.stringify(body); h["content-type"] = "application/json"; }
  const res = await fetch(path.startsWith("http") ? path : BASE + path, { method, headers: h, body: payload, redirect: "manual" });
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [kv] = c.split(";");
    const i = kv.indexOf("=");
    jar.set(kv.slice(0, i), kv.slice(i + 1));
  }
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, headers: res.headers, text, json };
}

const b64url = (buf) => Buffer.from(buf).toString("base64url");
let csrf = "";
const op = (name, input = {}) => http("POST", `/api/admin/op/${name}`, { body: input, headers: { "x-csrf-token": csrf, origin: BASE } });

async function authorize(scopes, redirect) {
  const reg = await http("POST", "/oauth/register", { body: { client_name: "E2E Test Client", redirect_uris: [redirect], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }, cookies: false });
  const clientId = reg.json?.client_id;
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = b64url(randomBytes(8));
  const q = new URLSearchParams({ response_type: "code", client_id: clientId ?? "", redirect_uri: redirect, scope: scopes.join(" "), state, code_challenge: challenge, code_challenge_method: "S256", resource: `${BASE}/mcp` });
  const page = await http("GET", `/authorize?${q}`);
  const handle = page.text.match(/name="handle" value="([^"]+)"/)?.[1]?.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
  const form = new URLSearchParams();
  form.append("handle", handle ?? "");
  form.append("decision", "approve");
  for (const s of scopes) form.append("scope", s);
  const consent = await fetch(`${BASE}/authorize`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", cookie: cookieHeader(), origin: BASE }, body: form, redirect: "manual" });
  const loc = consent.headers.get("location") ?? "";
  const cb = loc ? new URL(loc) : null;
  const code = cb?.searchParams.get("code");
  const tok = await http("POST", "/oauth/token", { form: { grant_type: "authorization_code", code: code ?? "", redirect_uri: redirect, client_id: clientId ?? "", code_verifier: verifier, resource: `${BASE}/mcp` }, cookies: false });
  return { reg, page, handle, consent, cb, state, code, tok, clientId, verifier };
}

let rpcId = 0;
async function mcp(token, method, params, extraHeaders = {}) {
  const r = await http("POST", "/mcp", { body: { jsonrpc: "2.0", id: ++rpcId, method, params }, headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...extraHeaders }, cookies: false });
  return r;
}
const call = async (token, name, args = {}) => {
  const r = await mcp(token, "tools/call", { name, arguments: args });
  return { status: r.status, result: r.json?.result, error: r.json?.error, structured: r.json?.result?.structuredContent, isError: r.json?.result?.isError, text: r.json?.result?.content?.[0]?.text };
};

async function main() {
  console.log(`MCP e2e against ${BASE}`);
  const login = await http("POST", "/api/admin/auth/login", { body: { email: process.env.ADMIN_EMAIL ?? "owner@petstore.test", password: process.env.ADMIN_PASSWORD ?? "" }, headers: { origin: BASE } });
  csrf = login.json?.csrf;
  check("Owner signs in to the admin panel", login.status === 200 && !!csrf, login.json);

  // A paid order to refund later (walk-in, cash collected).
  const order = await op("create_order", { customer: { name: "MCP Refund Test", phone: `97${String(Date.now()).slice(-8)}` }, items: [{ variant_id: 6001, quantity: 1 }], fulfillment: "pickup", payment_method: "cash", mark_paid: true, source: "walkin", idempotency_key: `mcp-e2e-${Date.now()}` });
  const orderNo = order.json?.result?.order?.order_number;
  check("Seed: paid walk-in order for refund flow", !!orderNo, order.json);

  // ── OAuth: limited scopes (no PII, no settings) ──
  const redirect = "http://localhost:9999/callback";
  const scopes = ["catalog.read", "orders.read", "orders.write", "customers.read", "reports.read", "offline_access"];
  const a = await authorize(scopes, redirect);
  check("Dynamic client registration", a.reg.status === 201 && !!a.clientId, a.reg.json ?? a.reg.text);
  check("Consent page shown to signed-in staff with scope choices", a.page.status === 200 && !!a.handle && /catalog\.read/.test(a.page.text), a.page.status);
  check("Consent page cannot be framed (clickjacking)", a.page.headers.get("x-frame-options") === "DENY" && /frame-ancestors 'none'/.test(a.page.headers.get("content-security-policy") ?? ""), a.page.headers.get("content-security-policy"));
  check("Consent redirects back with code and same state", a.consent.status === 302 && !!a.code && a.cb?.searchParams.get("state") === a.state, a.consent.headers.get("location"));
  check("Token exchange with PKCE verifier", a.tok.status === 200 && !!a.tok.json?.access_token && /Bearer/i.test(a.tok.json?.token_type ?? ""), a.tok.json ?? a.tok.text);
  const token = a.tok.json?.access_token;

  // Separate authorization for the negative PKCE check.
  const b = await authorize(["catalog.read"], redirect);
  const wrongVerifier = await http("POST", "/oauth/token", { form: { grant_type: "authorization_code", code: b.code ?? "", redirect_uri: redirect, client_id: b.clientId ?? "", code_verifier: "wrong-verifier-wrong-verifier-wrong-verifier-123" }, cookies: false });
  check("Wrong PKCE verifier refused", wrongVerifier.status >= 400, wrongVerifier.status);

  // ── Protocol ──
  const init = await mcp(token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } });
  check("initialize returns server info + tools capability", init.status === 200 && !!init.json?.result?.serverInfo && !!init.json?.result?.capabilities?.tools, init.json);
  const note = await http("POST", "/mcp", { body: { jsonrpc: "2.0", method: "notifications/initialized" }, headers: { authorization: `Bearer ${token}` }, cookies: false });
  check("Notification acknowledged with 202", note.status === 202, note.status);
  const get = await http("GET", "/mcp", { headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" }, cookies: false });
  check("GET /mcp (no SSE stream offered) → 405", get.status === 405, get.status);
  const evil = await mcp(token, "ping", {}, { origin: "https://evil.example" });
  check("Foreign Origin refused (DNS-rebinding guard)", evil.status === 403, evil.status);

  const list = await mcp(token, "tools/list", {});
  const tools = list.json?.result?.tools ?? [];
  const names = new Set(tools.map((t) => t.name));
  check("tools/list returns SRS tools with JSON schemas", ["list_products", "get_order", "update_order_status", "preview_refund", "confirm_refund", "get_sales_summary"].every((n) => names.has(n)) && tools.every((t) => t.inputSchema?.type === "object"), [...names].slice(0, 20));
  check("Admin-only tools are not exposed over MCP", !names.has("decide_approval") && !names.has("upsert_user") && !names.has("list_mcp_grants"), [...names].filter((n) => /approval|user|grant/.test(n)));
  check("Tools carry annotations (read-only / destructive hints)", tools.find((t) => t.name === "list_products")?.annotations?.readOnlyHint === true && tools.find((t) => t.name === "confirm_refund")?.annotations?.destructiveHint === true, tools.find((t) => t.name === "confirm_refund")?.annotations);

  // ── Calls ──
  const lp = await call(token, "list_products", { limit: 3 });
  check("tools/call list_products → structured result", lp.status === 200 && !lp.isError && Array.isArray(lp.structured?.items ?? lp.structured?.result?.items), lp.text ?? lp.error);
  const go = await call(token, "get_order", { order_number: orderNo });
  const goOrder = go.structured?.result ?? go.structured;
  check("get_order works within scope", !go.isError && (goOrder?.order_number === orderNo), go.text);
  check("Phone masked without customers.pii scope", typeof goOrder?.customer_phone === "string" && /[•*x]/i.test(goOrder.customer_phone) && !/\d{10}/.test(goOrder.customer_phone.replace(/\D/g, "").length >= 10 ? goOrder.customer_phone : ""), goOrder?.customer_phone);
  const noScope = await call(token, "update_store_settings", { patch: { store: { name: "Hacked" } } });
  check("Tool outside granted scopes is refused", noScope.isError === true || !!noScope.error, noScope.text ?? noScope.error);
  const badArgs = await call(token, "get_order", { order_id: "not-a-number" });
  check("Invalid tool arguments → validation error (isError)", badArgs.isError === true && /VALIDATION|invalid|expected/i.test(badArgs.text ?? ""), badArgs.text);

  // ── Refund: preview → human approval → exactly-once execution ──
  const key = `mcp-refund-${Date.now()}`;
  const pv = await call(token, "preview_refund", { order_number: orderNo, reason: "Customer returned sealed pack", idempotency_key: key });
  const preview = pv.structured?.result ?? pv.structured;
  check("preview_refund returns immutable preview + approval token", !pv.isError && !!preview?.approval_token, pv.text);
  const pv2 = await call(token, "preview_refund", { order_number: orderNo, reason: "Customer returned sealed pack", idempotency_key: key });
  check("Same idempotency key replays the same preview", (pv2.structured?.result ?? pv2.structured)?.approval_token === preview?.approval_token, pv2.text);
  const early = await call(token, "confirm_refund", { approval_token: preview?.approval_token });
  check("AI cannot execute refund before human approval", early.isError === true && /APPROVAL|approv/i.test(early.text ?? ""), early.text);
  const pending = await op("list_approvals", { status: "pending" });
  const apv = pending.json?.result?.items?.find((x) => x.id === preview?.approval_id) ?? pending.json?.result?.items?.[0];
  check("Approval request visible to owner in admin panel", !!apv && /refund/.test(apv.action ?? apv.kind ?? ""), pending.json?.result?.items?.slice(0, 2));
  const decide = await op("decide_approval", { approval_id: apv?.id, decision: "approve" });
  check("Owner approval executes the refund", decide.status === 200, decide.json);
  const again = await call(token, "confirm_refund", { approval_token: preview?.approval_token });
  check("Re-confirm after execution is a no-op (exactly once)", !again.isError && again.structured?.already_executed === true, again.text);
  const after = await op("get_order", { order_number: orderNo });
  check("Order shows exactly one refund", after.json?.result?.refunds?.length === 1 && after.json?.result?.payment_status === "refunded", after.json?.result?.refunds);

  // ── Audit ──
  const auditR = await op("get_audit_log", { source: "mcp", limit: 50 });
  const acts = (auditR.json?.result?.items ?? []).map((x) => x.action);
  check("MCP calls are audited (reads, writes, denials)", acts.some((x) => /list_products|get_order/.test(x)) && acts.some((x) => /preview_refund|refund/.test(x)), acts.slice(0, 15));

  // ── Refresh + revocation ──
  const refresh = await http("POST", "/oauth/token", { form: { grant_type: "refresh_token", refresh_token: a.tok.json?.refresh_token ?? "", client_id: a.clientId ?? "" }, cookies: false });
  check("Refresh token issues a new access token", refresh.status === 200 && !!refresh.json?.access_token, refresh.json ?? refresh.text);
  const reuse = await http("POST", "/oauth/token", { form: { grant_type: "authorization_code", code: a.code ?? "", redirect_uri: redirect, client_id: a.clientId ?? "", code_verifier: a.verifier }, cookies: false });
  check("Authorization code cannot be reused", reuse.status >= 400, reuse.status);
  const grants = await op("list_mcp_grants", {});
  const g = (grants.json?.result?.items ?? grants.json?.result ?? []).find((x) => x.client_id === a.clientId);
  check("Grant listed for owner", !!g, grants.json);
  const rv = await op("revoke_mcp_grant", { grant_id: g?.id });
  check("Owner revokes the AI client", rv.status === 200, rv.json);
  const dead = await mcp(refresh.json?.access_token ?? token, "tools/list", {});
  check("Revoked tokens stop working immediately", dead.status === 401, dead.status);

  // ── Role ∩ scope: marketing user cannot gain order-write via scopes ──
  const mkEmail = `mkt-${Date.now()}@petstore.test`;
  const mk = await op("upsert_user", { email: mkEmail, name: "Marketing E2E", role: "marketing", status: "active" });
  check("Owner creates a marketing staff user", mk.status === 200, mk.json);
  const mkId = mk.json?.result?.find((u) => u.email === mkEmail)?.id;
  const mkPassword = `e2e-${crypto.randomUUID()}`;
  const mkPw = await http("POST", `/api/admin/users/${mkId}/password`, { body: { password: mkPassword }, headers: { "x-csrf-token": csrf, origin: BASE } });
  check("Owner sets the marketing user's password", mkPw.status === 200, mkPw.json);
  jar.clear();
  const mkLogin = await http("POST", "/api/admin/auth/login", { body: { email: mkEmail, password: mkPassword }, headers: { origin: BASE } });
  check("Marketing user signs in", mkLogin.status === 200, mkLogin.json);
  const m = await authorize(["catalog.read", "orders.write", "campaigns.write"].filter(Boolean), redirect);
  check("Consent page offers only scopes the role can use", m.page.status === 200 && !/value="orders\.write"/.test(m.page.text) && !/value="settings\.write"/.test(m.page.text), (m.page.text.match(/value="([a-z_.]+)"/g) ?? []).join(","));
  const mtoken = m.tok.json?.access_token;
  const mUpd = await call(mtoken, "update_order_status", { order_number: orderNo, to_status: "cancelled", note: "AI attempt" });
  check("Marketing AI token cannot change orders (role ∩ scope)", mUpd.isError === true || !!mUpd.error, mUpd.text ?? mUpd.error);
  const mList = await mcp(mtoken, "tools/list", {});
  const mNames = new Set((mList.json?.result?.tools ?? []).map((t) => t.name));
  check("Marketing AI sees no order-write or refund tools", !mNames.has("update_order_status") && !mNames.has("confirm_refund"), [...mNames]);
  console.log(out.join("\n"));
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.log(out.join("\n")); console.error(e); process.exit(1); });
