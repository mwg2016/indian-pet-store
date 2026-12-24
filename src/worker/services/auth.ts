import { z } from "zod";
import type { Env } from "../env";
import { all, assert, audit, auditStmt, batch, type Ctx, first, permsForRole, requirePerm, type Role, run, stmt } from "../lib/context";
import { b64urlDecode, randomToken, sha256Hex } from "../lib/crypto";
import { AppError, forbidden, invalid, notFound } from "../lib/errors";
import { hashPassword, PASSWORD_MAX, passwordProblem, verifyPassword } from "../lib/password";
import { addMinutes, nowIso } from "../lib/time";

/**
 * Staff sign in with their email and a password the owner set for them (lib/password.ts). Five wrong
 * passwords in a row lock the account for 15 minutes, and one network address gets at most 20 wrong
 * attempts in 15 minutes. Cloudflare Access (SSO with MFA, free for small teams) can also sit in front
 * of /admin: the Worker verifies its JWT itself (signature, audience, issuer, expiry). Either way the
 * Worker then issues its own HttpOnly/SameSite=Strict session with a CSRF token.
 */
const SESSION_HOURS = 12;

let jwksCache: { at: number; team: string; keys: Map<string, CryptoKey> } | null = null;

async function accessKeys(team: string) {
  if (jwksCache && jwksCache.team === team && Date.now() - jwksCache.at < 10 * 60_000) return jwksCache.keys;
  const res = await fetch(`${team.replace(/\/$/, "")}/cdn-cgi/access/certs`);
  if (!res.ok) throw new AppError("PROVIDER_ERROR", "Could not load Cloudflare Access keys");
  const { keys } = (await res.json()) as { keys: (JsonWebKey & { kid: string })[] };
  const map = new Map<string, CryptoKey>();
  for (const k of keys) map.set(k.kid, await crypto.subtle.importKey("jwk", k, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
  jwksCache = { at: Date.now(), team, keys: map };
  return map;
}

export async function verifyAccessJwt(env: Env, jwt: string): Promise<{ email: string } | null> {
  if (!env.CF_ACCESS_TEAM_DOMAIN || !env.CF_ACCESS_AUD) return null;
  const [h, p, s] = jwt.split(".");
  if (!h || !p || !s) return null;
  try {
    const header = JSON.parse(new TextDecoder().decode(b64urlDecode(h)));
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(p)));
    if (header.alg !== "RS256") return null;
    const key = (await accessKeys(env.CF_ACCESS_TEAM_DOMAIN)).get(header.kid);
    if (!key) return null;
    const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlDecode(s), new TextEncoder().encode(`${h}.${p}`));
    if (!ok) return null;
    const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    const now = Math.floor(Date.now() / 1000);
    if (!aud.includes(env.CF_ACCESS_AUD)) return null;
    if (payload.iss !== env.CF_ACCESS_TEAM_DOMAIN.replace(/\/$/, "")) return null;
    if (typeof payload.exp !== "number" || payload.exp < now) return null;
    if (typeof payload.email !== "string") return null;
    return { email: payload.email.toLowerCase() };
  } catch {
    return null;
  }
}

export interface StaffUser {
  id: number;
  email: string;
  name: string;
  role: Role;
  status: string;
  /** False until a password is set (the person then signs in through Cloudflare Access only). */
  has_password?: boolean;
}

// ── Password sign-in ──
const MAX_FAILS = 5;
const LOCK_MINUTES = 15;
const MAX_FAILS_PER_IP = 20; // per 15 minutes

async function authAudit(env: Env, e: { action: string; outcome: "success" | "denied"; userId?: number | null; label: string; ip: string | null; detail?: string }) {
  try {
    await run(
      env.DB,
      `INSERT INTO audit_logs (actor_type, actor_id, actor_label, source, action, resource_type, resource_id, outcome, detail, ip, created_at)
       VALUES ('user', ?, ?, 'admin', ?, 'user', ?, ?, ?, ?, ?)`,
      e.userId == null ? null : String(e.userId), e.label.slice(0, 200), e.action, e.userId == null ? null : String(e.userId), e.outcome, e.detail ?? null, e.ip, nowIso(),
    );
  } catch (err) {
    console.error("audit write failed", (err as Error).message);
  }
}

/** Email + password → the staff member, or an error that doesn't say which of the two was wrong. */
export async function passwordLogin(env: Env, emailInput: unknown, passwordInput: unknown, ip: string | null): Promise<StaffUser> {
  const email = String(emailInput ?? "").trim().toLowerCase().slice(0, 200);
  const password = typeof passwordInput === "string" ? passwordInput : "";
  if (!email || !password) throw invalid("Enter your email and password");
  if (password.length > PASSWORD_MAX) throw new AppError("UNAUTHORIZED", "Email or password is incorrect");
  const now = nowIso();
  if (ip) {
    const tries = await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM audit_logs WHERE created_at > ? AND action = 'auth.login_failed' AND ip = ?", addMinutes(now, -15), ip);
    if (Number(tries?.n ?? 0) >= MAX_FAILS_PER_IP) throw new AppError("RATE_LIMITED", "Too many sign-in attempts. Please wait 15 minutes and try again.");
  }
  const u = await first<any>(env.DB, "SELECT id, email, name, role, status, password_hash, failed_logins, locked_until FROM users WHERE email = ?", email);
  if (u?.locked_until && u.locked_until > now) throw new AppError("RATE_LIMITED", "Too many wrong passwords. Please wait 15 minutes and try again, or ask the store owner to set a new password.");
  const check = await verifyPassword(password, u?.password_hash);
  if (!u || !check.ok) {
    if (u) {
      const fails = Number(u.failed_logins ?? 0) + 1;
      const lock = fails >= MAX_FAILS;
      await run(env.DB, "UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?", lock ? 0 : fails, lock ? addMinutes(now, LOCK_MINUTES) : null, u.id);
    }
    await authAudit(env, { action: "auth.login_failed", outcome: "denied", userId: u?.id ?? null, label: email, ip, detail: u ? (u.password_hash ? "wrong password" : "no password set") : "unknown email" });
    throw new AppError("UNAUTHORIZED", "Email or password is incorrect");
  }
  if (u.status !== "active") {
    await authAudit(env, { action: "auth.login_failed", outcome: "denied", userId: u.id, label: email, ip, detail: "account disabled" });
    throw new AppError("FORBIDDEN", "This account is disabled. Ask the store owner.");
  }
  if (check.rehash) await run(env.DB, "UPDATE users SET failed_logins = 0, locked_until = NULL, password_hash = ? WHERE id = ?", await hashPassword(password), u.id);
  else if (u.failed_logins || u.locked_until) await run(env.DB, "UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?", u.id);
  await authAudit(env, { action: "auth.login", outcome: "success", userId: u.id, label: email, ip });
  return { id: u.id, email: u.email, name: u.name, role: u.role, status: u.status, has_password: true };
}

/** The owner sets (or resets) another staff member's password; that person is signed out everywhere. */
export async function setStaffPassword(ctx: Ctx, userId: number, password: unknown) {
  requirePerm(ctx, "users:manage");
  if (ctx.source !== "admin") throw forbidden("Passwords can only be set in the admin panel");
  if (userId === ctx.actor.userId) throw invalid("Change your own password from your account menu");
  const u = await first<{ id: number; email: string }>(ctx.db, "SELECT id, email FROM users WHERE id = ?", userId);
  assert(u, notFound("User"));
  const pw = typeof password === "string" ? password : "";
  const problem = passwordProblem(pw, u.email);
  if (problem) throw invalid(problem);
  const now = nowIso();
  await batch(ctx.db, [
    stmt(ctx.db, "UPDATE users SET password_hash = ?, password_changed_at = ?, failed_logins = 0, locked_until = NULL, updated_at = ? WHERE id = ?", await hashPassword(pw), now, now, userId),
    stmt(ctx.db, "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL", now, userId),
    auditStmt(ctx, { action: "user.password_set", resourceType: "user", resourceId: userId }),
  ]);
  return { id: userId, has_password: true };
}

/**
 * A signed-in staff member changes their own password. The current one is required once a password
 * exists; someone who has none yet (signed in through Cloudflare Access) can set a first one.
 * Their other sessions are signed out; this one stays.
 */
export async function changeOwnPassword(ctx: Ctx, currentSessionId: string, current: unknown, password: unknown) {
  const u = await first<any>(ctx.db, "SELECT id, email, password_hash, failed_logins FROM users WHERE id = ?", ctx.actor.userId);
  assert(u, notFound("User"));
  const now = nowIso();
  if (u.password_hash) {
    const ok = (await verifyPassword(typeof current === "string" ? current : "", u.password_hash)).ok;
    if (!ok) {
      const fails = Number(u.failed_logins ?? 0) + 1;
      const lock = fails >= MAX_FAILS;
      await run(ctx.db, "UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?", lock ? 0 : fails, lock ? addMinutes(now, LOCK_MINUTES) : null, u.id);
      await audit(ctx, { action: "user.password_change", outcome: "denied", resourceType: "user", resourceId: u.id, detail: "wrong current password" });
      throw invalid("Your current password is not right");
    }
  }
  const pw = typeof password === "string" ? password : "";
  const problem = passwordProblem(pw, u.email);
  if (problem) throw invalid(problem);
  await batch(ctx.db, [
    stmt(ctx.db, "UPDATE users SET password_hash = ?, password_changed_at = ?, failed_logins = 0, locked_until = NULL, updated_at = ? WHERE id = ?", await hashPassword(pw), now, now, u.id),
    stmt(ctx.db, "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND id <> ?", now, u.id, currentSessionId),
    auditStmt(ctx, { action: "user.password_change", resourceType: "user", resourceId: u.id }),
  ]);
  return { ok: true };
}

export async function createSession(env: Env, user: StaffUser, method: string, ip: string | null, ua: string | null) {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const now = nowIso();
  await run(env.DB, "INSERT INTO sessions (id, user_id, csrf_token, auth_method, ip, user_agent, created_at, last_seen_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?)",
    await sha256Hex(token), user.id, csrf, method, ip, ua?.slice(0, 200) ?? null, now, now, addMinutes(now, SESSION_HOURS * 60));
  await run(env.DB, "UPDATE users SET last_login_at = ? WHERE id = ?", now, user.id);
  return { token, csrf, maxAge: SESSION_HOURS * 3600 };
}

export async function loadSession(env: Env, token: string | undefined) {
  if (!token) return null;
  const id = await sha256Hex(token);
  const row = await first<any>(
    env.DB,
    `SELECT s.id AS sid, s.csrf_token, s.last_seen_at, u.id, u.email, u.name, u.role, u.status, (u.password_hash IS NOT NULL) AS has_password
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.id = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND s.auth_method <> 'dev'`, // passwordless dev sign-in was removed; its sessions no longer count
    id, nowIso(),
  );
  if (!row || row.status !== "active") return null;
  // Touch at most every 5 minutes (keeps D1 writes low).
  if (Date.now() - Date.parse(row.last_seen_at) > 5 * 60_000) await run(env.DB, "UPDATE sessions SET last_seen_at = ? WHERE id = ?", nowIso(), id);
  return { sessionId: id as string, csrf: row.csrf_token as string, user: { id: row.id, email: row.email, name: row.name, role: row.role as Role, status: row.status, has_password: !!row.has_password } as StaffUser };
}

export async function revokeSession(env: Env, token: string) {
  await run(env.DB, "UPDATE sessions SET revoked_at = ? WHERE id = ?", nowIso(), await sha256Hex(token));
}

/** Resolve the staff user for an authenticated email. The first owner is bootstrapped from OWNER_EMAIL. */
export async function userForEmail(env: Env & { OWNER_EMAIL?: string }, email: string): Promise<StaffUser | null> {
  const u = await first<StaffUser>(env.DB, "SELECT id, email, name, role, status FROM users WHERE email = ?", email);
  if (u) return u.status === "active" ? u : null;
  const owners = await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM users WHERE role = 'owner'");
  if (!owners?.n && env.OWNER_EMAIL && env.OWNER_EMAIL.toLowerCase() === email) {
    const now = nowIso();
    await run(env.DB, "INSERT INTO users (email, name, role, status, created_at, updated_at) VALUES (?, ?, 'owner', 'active', ?, ?)", email, email.split("@")[0], now, now);
    return first<StaffUser>(env.DB, "SELECT id, email, name, role, status FROM users WHERE email = ?", email);
  }
  return null;
}

// ── Staff management (owner only) ──
export const UserInput = z.object({
  id: z.number().int().optional(),
  email: z.string().email().max(200),
  name: z.string().trim().min(1).max(100),
  role: z.enum(["owner", "admin", "operations", "marketing"]),
  status: z.enum(["active", "disabled"]).default("active"),
});

export async function listUsers(ctx: Ctx) {
  requirePerm(ctx, "users:manage");
  const users = await all<any>(
    ctx.db,
    "SELECT id, email, name, role, status, last_login_at, created_at, (password_hash IS NOT NULL) AS has_password, password_changed_at, locked_until FROM users ORDER BY role, name",
  );
  const now = nowIso();
  return users.map((u) => ({ ...u, has_password: !!u.has_password, locked: !!u.locked_until && u.locked_until > now, permissions: [...permsForRole(u.role)] }));
}

export async function upsertUser(ctx: Ctx, input: z.infer<typeof UserInput>) {
  requirePerm(ctx, "users:manage");
  if (ctx.source === "mcp") throw forbidden("Staff roles can only be changed by the owner in the admin panel");
  const now = nowIso();
  if (input.id) {
    const before = await first<any>(ctx.db, "SELECT id, role, status FROM users WHERE id = ?", input.id);
    assert(before, notFound("User"));
    if (before.id === ctx.actor.userId && (input.role !== "owner" || input.status !== "active")) throw invalid("You cannot demote or disable yourself");
    await run(ctx.db, "UPDATE users SET email = ?, name = ?, role = ?, status = ?, updated_at = ? WHERE id = ?", input.email.toLowerCase(), input.name, input.role, input.status, now, input.id);
    if (input.status === "disabled" || input.role !== before.role) await run(ctx.db, "UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL", now, input.id);
    await audit(ctx, { action: "user.update", resourceType: "user", resourceId: input.id, before: { role: before.role, status: before.status }, after: { role: input.role, status: input.status } });
  } else {
    const r = await run(ctx.db, "INSERT INTO users (email, name, role, status, created_at, updated_at) VALUES (?,?,?,?,?,?)", input.email.toLowerCase(), input.name, input.role, input.status, now, now);
    await audit(ctx, { action: "user.create", resourceType: "user", resourceId: r.meta.last_row_id, after: { email: input.email, role: input.role } });
  }
  return listUsers(ctx);
}

/**
 * The owner deletes a staff account for good. The person is signed out at once and AI clients they
 * connected stop working. Orders, approvals and the audit log keep their email (those store it as text),
 * and the same email can be added again later. Disabling is the reversible alternative.
 */
export async function deleteUser(ctx: Ctx, id: number) {
  requirePerm(ctx, "users:manage");
  if (ctx.source !== "admin") throw forbidden("Staff can only be deleted by the owner in the admin panel");
  if (id === ctx.actor.userId) throw invalid("You can't delete your own account");
  const u = await first<{ id: number; email: string; name: string; role: string; status: string }>(ctx.db, "SELECT id, email, name, role, status FROM users WHERE id = ?", id);
  assert(u, notFound("User"));
  if (u.role === "owner") {
    const others = await first<{ n: number }>(ctx.db, "SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND status = 'active' AND id <> ?", id);
    if (!Number(others?.n)) throw invalid("The store must keep at least one active owner");
  }
  // Revoke their AI clients' tokens too. Even if this fails, the MCP server refuses accounts that no longer exist.
  try {
    let cursor: string | undefined;
    do {
      const list = await ctx.env.OAUTH_PROVIDER.listUserGrants(String(id), cursor ? { cursor } : undefined);
      for (const g of list.items) await ctx.env.OAUTH_PROVIDER.revokeGrant(g.id, String(id));
      cursor = list.cursor;
    } while (cursor);
  } catch (e) {
    console.error("revoking AI clients of a deleted staff member failed", (e as Error).message);
  }
  await batch(ctx.db, [
    stmt(ctx.db, "DELETE FROM sessions WHERE user_id = ?", id),
    stmt(ctx.db, "DELETE FROM oauth_grants WHERE user_id = ?", id),
    stmt(ctx.db, "DELETE FROM users WHERE id = ?", id),
    auditStmt(ctx, { action: "user.delete", resourceType: "user", resourceId: id, before: { email: u.email, name: u.name, role: u.role, status: u.status } }),
  ]);
  return listUsers(ctx);
}

// ── MCP grants (what each staff user authorized; revocation) ──
export async function listMcpGrants(ctx: Ctx) {
  const mine = !ctx.perms.has("users:manage");
  return all(ctx.db, `SELECT g.*, u.email FROM oauth_grants g JOIN users u ON u.id = g.user_id ${mine ? "WHERE g.user_id = ?" : ""} ORDER BY g.id DESC LIMIT 100`, ...(mine ? [ctx.actor.userId] : []));
}

export async function revokeMcpGrant(ctx: Ctx, id: number) {
  const g = await first<any>(ctx.db, "SELECT * FROM oauth_grants WHERE id = ?", id);
  assert(g, notFound("Grant"));
  if (g.user_id !== ctx.actor.userId && !ctx.perms.has("users:manage")) throw forbidden();
  if (g.grant_id) await ctx.env.OAUTH_PROVIDER.revokeGrant(g.grant_id, String(g.user_id));
  else {
    // Fallback: revoke every grant this user gave this client.
    const list = await ctx.env.OAUTH_PROVIDER.listUserGrants(String(g.user_id));
    for (const it of list.items) if (it.clientId === g.client_id) await ctx.env.OAUTH_PROVIDER.revokeGrant(it.id, String(g.user_id));
  }
  await run(ctx.db, "UPDATE oauth_grants SET revoked_at = ? WHERE id = ?", nowIso(), id);
  await audit(ctx, { action: "mcp.grant_revoke", resourceType: "oauth_grant", resourceId: id, after: { client: g.client_name } });
  return { revoked: id };
}
