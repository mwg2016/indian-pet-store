import { z } from "zod";
import type { Env } from "../env";
import { type Ctx, first, permsForMcp, type Role } from "../lib/context";
import { AppError, mapDbError } from "../lib/errors";
import { mcpTools, runOp, toolPermission } from "../ops";

/**
 * Remote MCP server: stateless Streamable HTTP (POST JSON-RPC → application/json response).
 * Auth is enforced before this handler by @cloudflare/workers-oauth-provider (OAuth 2.1 + PKCE,
 * short-lived tokens). Each call re-loads the staff user, so disabling a user or changing a role
 * takes effect immediately; effective permissions = role ∩ granted scopes.
 */
const SUPPORTED_VERSIONS = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "pet-store-admin", title: "Pet Store Admin", version: "1.0.0" };

const INSTRUCTIONS = `Tools for operating a local Indian pet food, supplies and pet-medicine store.
- Money is always integer paise (₹1 = 100 paise). Times are UTC ISO-8601; the business calendar is Asia/Kolkata.
- Customer phone numbers and addresses are masked unless the customers.pii scope was granted.
- Refunds, campaign sends, customer merges and sensitive settings use preview → human approval → confirm. A person must approve in the admin panel; never claim something was sent/refunded until confirm succeeds.
- Never fabricate consent. You may record opt-outs, never opt-ins.
- Do not give medical advice, dosing, or recommend medicines. Medicine reminders are internal-only.
- Pass idempotency_key on writes you might retry.`;

interface Props { userId: number; email: string }

type Json = Record<string, unknown>;
const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const rpcError = (id: unknown, code: number, message: string, data?: unknown) => ({ jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } });

let toolCache: unknown[] | null = null;
function toolList() {
  if (toolCache) return toolCache;
  toolCache = mcpTools().map(([name, d]) => {
    const schema = z.toJSONSchema(d.input, { io: "input", unrepresentable: "any" }) as Json;
    delete schema.$schema;
    if (d.write && name !== "create_order") {
      schema.properties = { ...(schema.properties as Json), idempotency_key: { type: "string", maxLength: 80, description: "Optional: repeat-safe key for this write" } };
    }
    return {
      name,
      title: d.title,
      description: d.description,
      inputSchema: schema,
      annotations: { title: d.title, readOnlyHint: !d.write, destructiveHint: !!d.destructive, idempotentHint: !d.write, openWorldHint: false },
    };
  });
  return toolCache;
}

async function handleMessage(env: Env, msg: Json, ctxFactory: () => Promise<Ctx>): Promise<Json | null> {
  const id = msg.id;
  const method = String(msg.method ?? "");
  const isNotification = id === undefined || id === null;
  if (msg.jsonrpc !== "2.0" || !method) return isNotification ? null : rpcError(id ?? null, -32600, "Invalid Request");
  if (method.startsWith("notifications/")) return null;
  switch (method) {
    case "initialize": {
      const requested = String((msg.params as Json)?.protocolVersion ?? "");
      return rpcResult(id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list": {
      const perms = (await ctxFactory()).perms;
      return rpcResult(id, { tools: (toolList() as Array<{ name: string }>).filter((t) => perms.has(toolPermission(t.name))) });
    }
    case "tools/call": {
      const params = (msg.params ?? {}) as Json;
      const name = String(params.name ?? "");
      if (!(toolList() as Array<{ name: string }>).some((t) => t.name === name)) return rpcError(id, -32602, `Unknown tool: ${name}`);
      const ctx = await ctxFactory();
      try {
        const result = await runOp(ctx, name, params.arguments ?? {});
        const structured = result && typeof result === "object" && !Array.isArray(result) ? (result as Json) : { result };
        return rpcResult(id, { content: [{ type: "text", text: JSON.stringify(result ?? null) }], structuredContent: structured, isError: false });
      } catch (e) {
        const err = mapDbError(e);
        const payload = err instanceof AppError ? { code: err.code, message: err.message, details: err.details } : { code: "INTERNAL", message: "Internal error" };
        if (!(err instanceof AppError)) console.error("mcp tool error", name, (err as Error)?.stack ?? err);
        return rpcResult(id, { content: [{ type: "text", text: JSON.stringify({ error: payload }) }], structuredContent: { error: payload }, isError: true });
      }
    }
    default:
      return isNotification ? null : rpcError(id, -32601, `Method not found: ${method}`);
  }
}

export const mcpApiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext & { props?: Props; auth?: { scope: string[]; clientId?: string } }): Promise<Response> {
    if (request.method === "GET" || request.method === "DELETE") {
      // Stateless server: no standalone SSE stream and no sessions to delete.
      return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
    }
    if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(env.PUBLIC_BASE_URL).origin && !(env.ENVIRONMENT !== "production" && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin))) {
      return new Response("Forbidden origin", { status: 403 });
    }
    const text = await request.text();
    if (text.length > 1024 * 1024) return Response.json(rpcError(null, -32600, "Request too large"), { status: 413 });
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return Response.json(rpcError(null, -32700, "Parse error"), { status: 400 });
    }

    const props = ctx.props as Props | undefined;
    const scopes = ctx.auth?.scope ?? [];
    let built: Ctx | null = null;
    const ctxFactory = async () => {
      if (built) return built;
      const user = props?.userId ? await first<{ id: number; email: string; role: Role; status: string }>(env.DB, "SELECT id, email, role, status FROM users WHERE id = ?", props.userId) : null;
      if (!user || user.status !== "active") throw new AppError("UNAUTHORIZED", "This AI client's staff account is disabled");
      // Record activity for Admin → AI access (at most once per 5 minutes per client).
      if (ctx.auth?.clientId) {
        const now = new Date();
        ctx.waitUntil(
          env.DB.prepare("UPDATE oauth_grants SET last_used_at = ? WHERE client_id = ? AND user_id = ? AND revoked_at IS NULL AND (last_used_at IS NULL OR last_used_at < ?)")
            .bind(now.toISOString(), ctx.auth.clientId, user.id, new Date(now.getTime() - 5 * 60_000).toISOString())
            .run()
            .catch(() => undefined),
        );
      }
      built = {
        env,
        db: env.DB,
        actor: { type: "mcp", id: String(user.id), label: `mcp:${user.email}${ctx.auth?.clientId ? ` (${ctx.auth.clientId.slice(0, 24)})` : ""}`, userId: user.id, role: user.role, scopes },
        source: "mcp",
        requestId: crypto.randomUUID(),
        ip: request.headers.get("cf-connecting-ip"),
        perms: permsForMcp(user.role, scopes),
        waitUntil: (p) => ctx.waitUntil(p),
      };
      return built;
    };

    const messages = Array.isArray(body) ? body : [body];
    const out: Json[] = [];
    for (const m of messages) {
      try {
        const r = await handleMessage(env, (m ?? {}) as Json, ctxFactory);
        if (r) out.push(r);
      } catch (e) {
        const err = e as AppError;
        out.push(rpcError((m as Json)?.id ?? null, -32001, err.message ?? "Unauthorized"));
      }
    }
    if (!out.length) return new Response(null, { status: 202 });
    return Response.json(Array.isArray(body) ? out : out[0], { headers: { "Cache-Control": "no-store" } });
  },
};
