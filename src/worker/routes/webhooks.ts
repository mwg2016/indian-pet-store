import { Hono } from "hono";
import { run } from "../lib/context";
import { safeEqual, sha256Hex } from "../lib/crypto";
import { nowIso } from "../lib/time";
import { handleWebhookEvent } from "../services/messaging";
import { handleRazorpayEvent } from "../services/payments";
import { verifyWebhookSignature } from "../services/razorpay";
import { whatsapp } from "../services/whatsapp";
import type { HonoEnv } from "./util";

/** Signed, deduplicated webhook receivers. Unsigned/invalid requests never change state. */
export const webhooks = new Hono<HonoEnv>();

webhooks.post("/razorpay", async (c) => {
  const raw = await c.req.text();
  if (raw.length > 256 * 1024) return c.text("too large", 413);
  if (!(await verifyWebhookSignature(c.env, raw, c.req.header("x-razorpay-signature") ?? null))) return c.text("invalid signature", 401);
  let body: any;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.text("bad json", 400);
  }
  const eventId = c.req.header("x-razorpay-event-id") ?? (await sha256Hex(raw));
  try {
    const r = await handleRazorpayEvent(c.env, eventId, body);
    return c.json({ ok: true, ...r });
  } catch (e) {
    console.error("razorpay webhook", (e as Error).message);
    return c.json({ ok: false }, 500); // Razorpay retries
  }
});

// Meta webhook subscription handshake.
webhooks.get("/whatsapp", (c) => {
  const mode = c.req.query("hub.mode");
  const token = c.req.query("hub.verify_token") ?? "";
  const challenge = c.req.query("hub.challenge") ?? "";
  if (mode === "subscribe" && c.env.WA_VERIFY_TOKEN && safeEqual(token, c.env.WA_VERIFY_TOKEN)) return c.text(challenge);
  return c.text("forbidden", 403);
});

webhooks.post("/whatsapp", async (c) => {
  const raw = await c.req.text();
  if (raw.length > 512 * 1024) return c.text("too large", 413);
  const wa = whatsapp(c.env);
  if (!(await wa.verifySignature(raw, c.req.header("x-hub-signature-256") ?? null))) return c.text("invalid signature", 401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.text("bad json", 400);
  }
  const events = wa.normalizeWebhook(body);
  for (const ev of events) {
    const eventId = ev.type === "inbound" ? `in:${ev.messageId}` : `st:${ev.messageId}:${ev.status}`;
    const ins = await run(c.env.DB, "INSERT INTO webhook_events (provider, event_id, event_type, status, received_at) VALUES ('whatsapp', ?, ?, 'processing', ?) ON CONFLICT(provider, event_id) DO NOTHING", eventId, ev.type, nowIso());
    if (!ins.meta.changes) continue; // duplicate delivery
    try {
      const status = await handleWebhookEvent(c.env, ev);
      await run(c.env.DB, "UPDATE webhook_events SET status = ? WHERE provider = 'whatsapp' AND event_id = ?", status, eventId);
    } catch (e) {
      await run(c.env.DB, "DELETE FROM webhook_events WHERE provider = 'whatsapp' AND event_id = ?", eventId);
      console.error("whatsapp webhook", (e as Error).message);
      return c.json({ ok: false }, 500);
    }
  }
  return c.json({ ok: true });
});

/** Dev-only: simulate an inbound WhatsApp message (e.g. "STOP") without Meta. */
webhooks.post("/whatsapp/simulate", async (c) => {
  if (c.env.ENVIRONMENT === "production" || c.env.WHATSAPP_PROVIDER !== "mock") return c.text("not found", 404);
  const { phone, text } = await c.req.json<{ phone: string; text: string }>();
  const { normalizePhone } = await import("../lib/phone");
  const p = normalizePhone(phone);
  if (!p) return c.text("bad phone", 400);
  const r = await handleWebhookEvent(c.env, { type: "inbound", phone: p, messageId: `sim.${Date.now()}`, text, timestamp: nowIso() });
  return c.json({ ok: true, result: r });
});
