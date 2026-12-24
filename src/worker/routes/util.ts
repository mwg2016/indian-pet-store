import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Env } from "../env";
import { AppError, mapDbError } from "../lib/errors";

export type HonoEnv = { Bindings: Env; Variables: { requestId: string } };

export function clientIp(c: Context) {
  return c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
}

export function isSecure(c: Context) {
  return new URL(c.req.url).protocol === "https:";
}

export function errorResponse(c: Context, e: unknown) {
  const err = mapDbError(e);
  if (err instanceof AppError) return c.json(err.toJSON(), err.status as ContentfulStatusCode);
  console.error("unhandled", (err as Error)?.stack ?? err);
  return c.json({ error: { code: "INTERNAL", message: "Something went wrong. Please try again." } }, 500);
}

/**
 * Same-origin check for state-changing browser requests (CSRF defence in depth).
 * Accepts the request's own origin and PUBLIC_BASE_URL; outside production also localhost
 * (the Vite dev server proxies the UI from another port).
 */
export function originAllowed(c: Context, origin: string | undefined | null): boolean {
  if (!origin) return true; // non-browser clients; session cookie is SameSite=Strict and CSRF token is still required
  if (origin === new URL(c.req.url).origin) return true;
  try {
    if (origin === new URL((c.env as Env).PUBLIC_BASE_URL).origin) return true;
  } catch {
    /* misconfigured base URL */
  }
  return (c.env as Env).ENVIRONMENT !== "production" && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

/** Cloudflare Turnstile (skipped when no secret is configured, e.g. local dev). */
export async function verifyTurnstile(env: Env, token: string | undefined, ip: string | null) {
  if (!env.TURNSTILE_SECRET_KEY) return true;
  if (!token) return false;
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET_KEY);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
  const data = (await res.json().catch(() => ({}))) as { success?: boolean };
  return !!data.success;
}

export async function readJson<T = unknown>(c: Context, maxBytes = 64 * 1024): Promise<T> {
  const len = Number(c.req.header("content-length") ?? 0);
  if (len > maxBytes) throw new AppError("VALIDATION_ERROR", "Request body too large");
  const text = await c.req.text();
  if (text.length > maxBytes) throw new AppError("VALIDATION_ERROR", "Request body too large");
  try {
    return (text ? JSON.parse(text) : {}) as T;
  } catch {
    throw new AppError("VALIDATION_ERROR", "Invalid JSON body");
  }
}
