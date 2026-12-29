import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import type { Db } from "./lib/db";

export interface Env {
  /**
   * Database handle for the current invocation (lib/db.ts, index.ts withDb): D1 or PostgreSQL, by DB_ENGINE.
   * Never keep it in module scope.
   */
  DB: Db;
  /** "d1" (default) or "postgres": which database to use (docs/DATABASE_SWITCH.md). */
  DB_ENGINE?: string;
  /** The Cloudflare D1 database (wrangler.jsonc d1_databases). Use DB, not this. */
  D1?: D1Database;
  /** PostgreSQL through Hyperdrive (DB_ENGINE=postgres). Use DB, not this. */
  HYPERDRIVE?: Hyperdrive;
  /** PostgreSQL URL: read by scripts and by `npm run dev:worker` for the local Hyperdrive (secret). */
  DATABASE_URL?: string;
  /** Storage limit in MB for the dashboard meter; D1 Free allows 500 MB per database. */
  DB_STORAGE_LIMIT_MB?: string;
  /** "1": log query count/time per request (local performance checks; lib/db.ts). */
  DB_LOG?: string;
  OAUTH_KV: KVNamespace;
  ASSETS: Fetcher;
  OAUTH_PROVIDER: OAuthHelpers;

  ENVIRONMENT: "development" | "staging" | "production";
  PUBLIC_BASE_URL: string;
  OWNER_EMAIL?: string; // bootstraps the first owner on their first Cloudflare Access sign-in (password sign-in: scripts/staff-password.mjs)

  // ── Secrets (wrangler secret put / .dev.vars) ──
  APP_SECRET: string; // HMAC key for signed order/preference links and OTP hashes (32+ chars)

  // Cloudflare Access (managed OIDC with MFA) for staff sign-in
  CF_ACCESS_TEAM_DOMAIN?: string; // e.g. https://yourteam.cloudflareaccess.com
  CF_ACCESS_AUD?: string; // Application Audience (AUD) tag

  // Razorpay Standard Checkout
  RAZORPAY_KEY_ID?: string;
  RAZORPAY_KEY_SECRET?: string;
  RAZORPAY_WEBHOOK_SECRET?: string;

  // WhatsApp Cloud API
  WHATSAPP_PROVIDER: "meta" | "mock";
  WA_API_VERSION?: string;
  WA_PHONE_NUMBER_ID?: string;
  WA_ACCESS_TOKEN?: string;
  WA_APP_SECRET?: string; // verifies X-Hub-Signature-256 on webhooks
  WA_VERIFY_TOKEN?: string; // webhook subscription handshake

  // Product photos in a public GitHub repository, fixed in code (src/shared/photos.ts); the database keeps only
  // the changing end of each link (lib/github.ts, docs/IMAGES.md)
  GITHUB_TOKEN?: string; // secret: fine-grained token, "Contents: Read and write" on the images repository only
  GITHUB_API_URL?: string; // default https://api.github.com

  /** "off" on a paid Cloudflare plan: no warnings about the free plan's daily limits (services/usage.ts). */
  USAGE_LIMITS?: string;

  // Turnstile (abuse-prone public forms)
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
}

export function isProd(env: Env) {
  return env.ENVIRONMENT === "production";
}
