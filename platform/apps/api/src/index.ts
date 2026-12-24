import { AppError, recordVisit, visitStats, type Role } from "@petcare/core";
import { Hono } from "hono";

type Env = { DB: D1Database; WEB_ORIGIN: string };

const app = new Hono<{ Bindings: Env }>();

// Spike-only CORS for the workers.dev setup (see wrangler.jsonc). Exactly one allowed origin.
app.use("/api/*", async (c, next) => {
  const origin = c.req.header("origin");
  if (c.req.method === "OPTIONS") {
    if (origin !== c.env.WEB_ORIGIN) return c.body(null, 403);
    return c.body(null, 204, { "access-control-allow-origin": origin, "access-control-allow-methods": "GET,POST", "access-control-allow-headers": "content-type", vary: "Origin" });
  }
  await next();
  if (origin === c.env.WEB_ORIGIN) {
    c.header("access-control-allow-origin", origin);
    c.header("vary", "Origin");
  }
});

app.onError((err, c) => {
  if (err instanceof AppError) return c.json({ error: { code: err.code, message: err.message } }, err.status as 400);
  console.error(err);
  return c.json({ error: { code: "INTERNAL", message: "Something went wrong" } }, 500);
});

app.get("/api/health", (c) => c.json({ ok: true, service: "petcare-api", time: new Date().toISOString() }));

// Public storefront beacon (role "public" may only write a visit).
app.post("/api/spike/visit", async (c) => {
  const row = await recordVisit({ db: c.env.DB, role: "public" }, await c.req.json().catch(() => null));
  return c.json({ result: row }, 201);
});

// Admin read. Phase 0 has no sign-in yet, so the role is fixed; Phase 5 takes it from the verified session.
app.get("/api/spike/stats", async (c) => {
  const role: Role = "owner";
  return c.json({ result: await visitStats({ db: c.env.DB, role }) });
});

app.notFound((c) => c.json({ error: { code: "NOT_FOUND", message: "No such route" } }, 404));

export default {
  fetch: app.fetch,
  // The one cron (every 10 minutes). Phase 4 claims a small outbox batch here with a lease.
  async scheduled(_event: ScheduledController, env: Env) {
    await env.DB.prepare("SELECT 1").run();
  },
} satisfies ExportedHandler<Env>;
