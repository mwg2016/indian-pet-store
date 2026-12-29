import type { Env } from "../env";
import { hmacHex, randomCode, safeEqual } from "../lib/crypto";
import { fromWaId, toWaId } from "../lib/phone";

/**
 * Provider adapter: the rest of the app only sees sendTemplate / sendReply / normalizeWebhook.
 * Meta Cloud API is the production provider; "mock" logs and fakes delivery for dev/staging.
 * Swapping in another official BSP (e.g. PayPerWA, Twilio) means adding one more class here.
 */
export type SendOutcome =
  | { ok: true; providerMessageId: string }
  | { ok: false; kind: "retryable" | "permanent" | "ambiguous"; error: string; status?: number };

export type WebhookEvent =
  | { type: "inbound"; phone: string; messageId: string; text: string; timestamp: string; profileName?: string }
  | { type: "status"; messageId: string; status: "sent" | "delivered" | "read" | "failed"; timestamp: string; error?: string; pricingCategory?: string };

export interface WhatsAppProvider {
  name: string;
  /** `otp`: an authentication template, whose one-time code (params[0]) Meta also requires on its "Copy code" button. */
  sendTemplate(toE164: string, templateName: string, language: string, params: string[], options?: { otp?: boolean }): Promise<SendOutcome>;
  sendReply(toE164: string, text: string): Promise<SendOutcome>;
  verifySignature(rawBody: string, signatureHeader: string | null): Promise<boolean>;
  normalizeWebhook(body: unknown): WebhookEvent[];
}

class MetaCloudProvider implements WhatsAppProvider {
  name = "meta";
  constructor(private env: Env) {}

  private async post(payload: unknown): Promise<SendOutcome> {
    const { WA_PHONE_NUMBER_ID, WA_ACCESS_TOKEN } = this.env;
    if (!WA_PHONE_NUMBER_ID || !WA_ACCESS_TOKEN) return { ok: false, kind: "permanent", error: "WhatsApp Cloud API is not configured" };
    const url = `https://graph.facebook.com/${this.env.WA_API_VERSION || "v23.0"}/${WA_PHONE_NUMBER_ID}/messages`;
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${WA_ACCESS_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(8000),
      });
    } catch (e) {
      // The request may or may not have reached Meta: never blindly retry (could double-send).
      return { ok: false, kind: "ambiguous", error: `Network/timeout: ${(e as Error).message}` };
    }
    const body = (await res.json().catch(() => ({}))) as any;
    if (res.ok && body?.messages?.[0]?.id) return { ok: true, providerMessageId: body.messages[0].id };
    const error = body?.error ? `${body.error.code ?? ""} ${body.error.message ?? ""}`.trim() : `HTTP ${res.status}`;
    if (res.status === 429 || res.status === 503 || body?.error?.code === 130429 || body?.error?.code === 131056) return { ok: false, kind: "retryable", error, status: res.status };
    if (res.status >= 500) return { ok: false, kind: "ambiguous", error, status: res.status };
    return { ok: false, kind: "permanent", error, status: res.status };
  }

  sendTemplate(to: string, name: string, language: string, params: string[], options: { otp?: boolean } = {}) {
    const components: unknown[] = params.length ? [{ type: "body", parameters: params.map((p) => ({ type: "text", text: p.slice(0, 1000) })) }] : [];
    // Meta sends the code button as a "url" button, also for the Copy code type.
    if (options.otp) components.push({ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: params[0] }] });
    return this.post({
      messaging_product: "whatsapp",
      to: toWaId(to),
      type: "template",
      template: {
        name,
        language: { code: language },
        components,
      },
    });
  }

  sendReply(to: string, text: string) {
    return this.post({ messaging_product: "whatsapp", to: toWaId(to), type: "text", text: { body: text.slice(0, 4096), preview_url: false } });
  }

  async verifySignature(rawBody: string, header: string | null) {
    if (!this.env.WA_APP_SECRET || !header?.startsWith("sha256=")) return false;
    const expected = await hmacHex(this.env.WA_APP_SECRET, rawBody);
    return safeEqual(expected, header.slice(7));
  }

  normalizeWebhook(body: any): WebhookEvent[] {
    const out: WebhookEvent[] = [];
    for (const entry of body?.entry ?? []) {
      for (const change of entry?.changes ?? []) {
        const v = change?.value ?? {};
        const names = new Map<string, string>((v.contacts ?? []).map((c: any) => [c.wa_id, c.profile?.name]));
        for (const m of v.messages ?? []) {
          const phone = fromWaId(String(m.from ?? ""));
          if (!phone) continue;
          const text = m.type === "text" ? m.text?.body : m.type === "button" ? m.button?.text : m.type === "interactive" ? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title : `[${m.type}]`;
          out.push({ type: "inbound", phone, messageId: m.id, text: String(text ?? ""), timestamp: new Date(Number(m.timestamp) * 1000).toISOString(), profileName: names.get(m.from) });
        }
        for (const s of v.statuses ?? []) {
          out.push({
            type: "status",
            messageId: s.id,
            status: s.status,
            timestamp: new Date(Number(s.timestamp) * 1000).toISOString(),
            error: s.errors?.[0] ? `${s.errors[0].code} ${s.errors[0].title ?? s.errors[0].message ?? ""}` : undefined,
            pricingCategory: s.pricing?.category,
          });
        }
      }
    }
    return out;
  }
}

class MockProvider implements WhatsAppProvider {
  name = "mock";
  async sendTemplate(to: string, name: string, language: string, params: string[]): Promise<SendOutcome> {
    console.log(`[whatsapp:mock] template ${name}/${language} → ${to}`, params);
    return { ok: true, providerMessageId: `mock.${randomCode(16)}` };
  }
  async sendReply(to: string, text: string): Promise<SendOutcome> {
    console.log(`[whatsapp:mock] text → ${to}: ${text}`);
    return { ok: true, providerMessageId: `mock.${randomCode(16)}` };
  }
  async verifySignature() {
    return true;
  }
  normalizeWebhook(body: any): WebhookEvent[] {
    return new MetaCloudProvider({} as Env).normalizeWebhook(body);
  }
}

export function whatsapp(env: Env): WhatsAppProvider {
  if (env.WHATSAPP_PROVIDER === "meta") return new MetaCloudProvider(env);
  if (env.ENVIRONMENT === "production") throw new Error("Mock WhatsApp provider is not allowed in production");
  return new MockProvider();
}
