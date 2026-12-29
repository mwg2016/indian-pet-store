import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { runCron } from "./cron";
import type { Env } from "./env";
import { MCP_SCOPES } from "./lib/context";
import { engineOf, withDb } from "./lib/db";
import { mcpApiHandler } from "./mcp/server";
import { admin } from "./routes/admin";
import { oauth } from "./routes/oauth";
import { seo } from "./routes/seo";
import { store } from "./routes/store";
import { errorResponse, type HonoEnv } from "./routes/util";
import { webhooks } from "./routes/webhooks";
import { trackUsage } from "./services/usage";

const app = new Hono<HonoEnv>();

app.use("*", async (c, next) => {
  c.set("requestId", c.req.header("cf-ray") ?? crypto.randomUUID());
  if (!c.env.APP_SECRET || c.env.APP_SECRET.length < 32) {
    return c.json({ error: { code: "NOT_CONFIGURED", message: "APP_SECRET is not configured (32+ chars). See docs/DEPLOYMENT.md" } }, 503);
  }
  await next();
});

app.use(
  "/api/*",
  secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    crossOriginResourcePolicy: "same-origin",
    referrerPolicy: "strict-origin-when-cross-origin",
    // A route that sets one of these itself keeps its own (the printable invoice carries a nonce policy).
    overwrite: false,
  }),
);

app.route("/api/store", store);
app.route("/api/admin", admin);
app.route("/webhooks", webhooks);
app.route("/", oauth);
app.route("/", seo);
// `db` names the database DB_ENGINE picked, so a deploy can be checked after switching it.
app.get("/api/health", (c) => c.json({ ok: true, env: c.env.ENVIRONMENT, db: engineOf(c.env) }));
app.onError((e, c) => errorResponse(c, e));
// Anything else falls through to the static SPA.
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

// The OAuth provider owns /.well-known/*, /oauth/token, /oauth/register and protects /mcp.
const providers = new Map<string, OAuthProvider<Env>>();
function provider(env: Env) {
  const base = env.PUBLIC_BASE_URL.replace(/\/$/, "");
  let p = providers.get(base);
  if (!p) {
    p = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: mcpApiHandler as any,
      defaultHandler: { fetch: (req: Request, env: Env, ctx: ExecutionContext) => app.fetch(req, env, ctx) } as any,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      scopesSupported: [...Object.keys(MCP_SCOPES), "offline_access"],
      accessTokenTTL: 3600, // short-lived access tokens
      refreshTokenTTL: 30 * 24 * 3600,
      resourceMetadata: { resource: `${base}/mcp`, authorization_servers: [base], resource_name: "Pet Store Admin MCP" },
      clientIdMetadataDocumentEnabled: false,
    });
    providers.set(base, p);
  }
  return p;
}

export default {
  // Every invocation gets env.DB, the D1 binding wrapped by lib/db.ts (query counts for DB_LOG=1).
  // Static assets never reach the Worker.
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    return withDb(env, ctx, async (e, c) => {
      try {
        return await provider(e).fetch(request, e, c);
      } finally {
        trackUsage(e.DB, c);
      }
    }, `${request.method} ${new URL(request.url).pathname}`);
  },
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(withDb(env, ctx, (e, c) => runCron(e, c), "cron"));
  },
} satisfies ExportedHandler<Env>;
