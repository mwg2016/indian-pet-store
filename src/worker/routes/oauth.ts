import { AuthorizationError, CimdFetchError, type ConsentDescription } from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { MCP_SCOPES, permsForRole, run } from "../lib/context";
import { nowIso } from "../lib/time";
import { authenticateStaff } from "./admin";
import { type HonoEnv, originAllowed } from "./util";

/** OAuth 2.1 authorization (consent) page for MCP clients. The signed-in staff member grants scopes. */
export const oauth = new Hono<HonoEnv>();

const esc = (v: string) => v.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

function allowedScopes(role: Parameters<typeof permsForRole>[0]) {
  const perms = permsForRole(role);
  return Object.entries(MCP_SCOPES).filter(([, s]) => s.perms.some((p) => perms.has(p)));
}

function page(d: ConsentDescription, handle: string, email: string, role: Parameters<typeof permsForRole>[0]) {
  const requested = new Set(d.scope);
  const scopes = allowedScopes(role)
    .map(([key, s]) => {
      const checked = requested.size ? requested.has(key) || key.endsWith(".read") : key.endsWith(".read");
      return `<label class="s"><input type="checkbox" name="scope" value="${esc(key)}" ${checked ? "checked" : ""}> <b>${esc(key)}</b><span>${esc(s.label)}</span></label>`;
    })
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Authorize ${esc(d.clientName)}</title>
<style>body{font:15px system-ui,sans-serif;max-width:560px;margin:32px auto;padding:0 16px;color:#1f2937}h1{font-size:20px}.box{border:1px solid #e5e7eb;border-radius:12px;padding:16px;margin:16px 0}
.s{display:grid;grid-template-columns:20px 1fr;gap:2px 8px;padding:8px 0;border-bottom:1px solid #f3f4f6}.s span{grid-column:2;color:#6b7280;font-size:13px}.warn{background:#fef3c7;padding:10px;border-radius:8px}
button{font:inherit;padding:10px 18px;border-radius:8px;border:1px solid #d1d5db;background:#fff;cursor:pointer}button.p{background:#0f766e;color:#fff;border-color:#0f766e}</style></head><body>
<h1>Allow <b>${esc(d.clientName)}</b> to operate the store as you?</h1>
<p>${d.clientDomain ? `Published by <b>${esc(d.clientDomain)}</b>.` : "This app registered itself; its name is not verified."} Access will be sent to <b>${esc(d.redirectHost)}</b>.</p>
${d.redirectIsLoopback ? '<p class="warn"><b>This sends access to an app on your computer.</b> Continue only if you just started connecting it.</p>' : ""}
<p>Signed in as <b>${esc(email)}</b> (${esc(role)}). The AI client can never do more than your role allows. Refunds, campaign sends and merges still need approval in the admin panel.</p>
<form method="post"><input type="hidden" name="handle" value="${esc(handle)}"><div class="box">${scopes}<label class="s"><input type="checkbox" name="scope" value="offline_access" checked> <b>offline_access</b><span>Stay connected (refresh tokens)</span></label></div>
<p><button class="p" name="decision" value="approve">Allow</button> <button name="decision" value="deny">Deny</button></p></form></body></html>`;
}

oauth.get("/authorize", async (c) => {
  const staff = await authenticateStaff(c);
  if (!staff) {
    const next = new URL(c.req.url);
    return c.redirect(`/admin/login?next=${encodeURIComponent(next.pathname + next.search)}`);
  }
  try {
    const o = c.env.OAUTH_PROVIDER;
    const req = await o.parseAuthRequest(c.req.raw);
    const details = await o.describeConsent(req);
    const consent = await o.beginConsent(req);
    consent.headers.set("Content-Type", "text/html; charset=utf-8");
    // Consent must never be framed (clickjacking) or cached.
    consent.headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    consent.headers.set("X-Frame-Options", "DENY");
    consent.headers.set("Cache-Control", "no-store");
    consent.headers.set("Referrer-Policy", "no-referrer");
    return new Response(page(details, consent.handle, staff.user.email, staff.user.role), { headers: consent.headers });
  } catch (e) {
    return authError(e);
  }
});

oauth.post("/authorize", async (c) => {
  const staff = await authenticateStaff(c);
  if (!staff) return c.text("Please sign in to the admin panel first", 401);
  const origin = c.req.header("origin");
  if (!originAllowed(c, origin)) return c.text("Cross-site request refused", 403);
  try {
    const o = c.env.OAUTH_PROVIDER;
    const form = await c.req.formData();
    const handle = String(form.get("handle") ?? "");
    if (form.get("decision") !== "approve") {
      const denied = await o.denyConsent(c.req.raw, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const roleScopes = new Set(allowedScopes(staff.user.role).map(([k]) => k).concat("offline_access"));
    const chosen = form.getAll("scope").map(String).filter((s) => roleScopes.has(s));
    const approved = await o.approveConsent(c.req.raw, handle, { scope: chosen });
    const client = await o.lookupClient(approved.request.clientId);
    const { redirectTo } = await o.completeAuthorization({
      request: approved.request,
      userId: String(staff.user.id),
      metadata: { email: staff.user.email, client: client?.clientName ?? approved.request.clientId },
      scope: chosen,
      props: { userId: staff.user.id, email: staff.user.email },
    });
    const grants = await o.listUserGrants(String(staff.user.id));
    const grant = grants.items.filter((g) => g.clientId === approved.request.clientId).sort((a, b) => b.createdAt - a.createdAt)[0];
    await run(c.env.DB, "INSERT INTO oauth_grants (grant_id, client_id, client_name, user_id, scopes, redirect_host, created_at) VALUES (?,?,?,?,?,?,?)",
      grant?.id ?? null, approved.request.clientId, client?.clientName ?? null, staff.user.id, chosen.join(" "), new URL(approved.request.redirectUri).host, nowIso());
    await run(c.env.DB, `INSERT INTO audit_logs (actor_type, actor_id, actor_label, source, action, resource_type, resource_id, after_json, outcome, created_at)
                         VALUES ('user', ?, ?, 'admin', 'mcp.authorize', 'oauth_client', ?, ?, 'success', ?)`,
      String(staff.user.id), staff.user.email, approved.request.clientId, JSON.stringify({ scopes: chosen, client: client?.clientName }), nowIso());
    approved.headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (e) {
    return authError(e);
  }
});

function authError(e: unknown) {
  if (e instanceof AuthorizationError && e.redirectTo) return Response.redirect(e.redirectTo, 302);
  if (e instanceof AuthorizationError || e instanceof CimdFetchError) {
    const msg = e instanceof AuthorizationError ? e.description : "This app could not be verified.";
    return new Response(esc(msg), { status: 400, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  throw e;
}
