import type { Env } from "../env";
import { hmacHex, safeEqual } from "../lib/crypto";
import { AppError } from "../lib/errors";

/** Minimal Razorpay REST client (Standard Checkout, server-created orders in paise). No card/UPI data ever touches us. */
function auth(env: Env) {
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) throw new AppError("NOT_CONFIGURED", "Online payment is not configured");
  return "Basic " + btoa(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`);
}

async function call<T>(env: Env, method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`https://api.razorpay.com/v1${path}`, {
      method,
      headers: { Authorization: auth(env), "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
    });
  } catch (e) {
    throw new AppError("PROVIDER_ERROR", `Payment provider unreachable: ${(e as Error).message}`);
  }
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw new AppError("PROVIDER_ERROR", data?.error?.description ?? `Razorpay HTTP ${res.status}`, { status: res.status, code: data?.error?.code });
  return data as T;
}

export interface RzpOrder { id: string; amount: number; currency: string; receipt: string; status: string }
export interface RzpPayment { id: string; order_id: string; amount: number; currency: string; status: string; method: string; captured: boolean; error_code?: string; error_description?: string }
export interface RzpRefund { id: string; payment_id: string; amount: number; status: string }

export function createRazorpayOrder(env: Env, amountPaise: number, receipt: string, notes: Record<string, string>) {
  return call<RzpOrder>(env, "POST", "/orders", { amount: amountPaise, currency: "INR", receipt, notes, payment_capture: 1 });
}

export function fetchPayment(env: Env, paymentId: string) {
  return call<RzpPayment>(env, "GET", `/payments/${encodeURIComponent(paymentId)}`);
}

export function fetchOrderPayments(env: Env, orderId: string) {
  return call<{ items: RzpPayment[] }>(env, "GET", `/orders/${encodeURIComponent(orderId)}/payments`);
}

export function capturePayment(env: Env, paymentId: string, amountPaise: number) {
  return call<RzpPayment>(env, "POST", `/payments/${encodeURIComponent(paymentId)}/capture`, { amount: amountPaise, currency: "INR" });
}

export function createRefund(env: Env, paymentId: string, amountPaise: number, notes: Record<string, string>, idempotencyReceipt: string) {
  return call<RzpRefund>(env, "POST", `/payments/${encodeURIComponent(paymentId)}/refund`, { amount: amountPaise, speed: "normal", notes, receipt: idempotencyReceipt });
}

/** Checkout handler signature: HMAC_SHA256(order_id + "|" + payment_id, key_secret). */
export async function verifyCheckoutSignature(env: Env, orderId: string, paymentId: string, signature: string) {
  if (!env.RAZORPAY_KEY_SECRET) return false;
  const expected = await hmacHex(env.RAZORPAY_KEY_SECRET, `${orderId}|${paymentId}`);
  return safeEqual(expected, signature);
}

/** Webhook signature: HMAC_SHA256(raw body, webhook secret) in X-Razorpay-Signature. */
export async function verifyWebhookSignature(env: Env, rawBody: string, signature: string | null) {
  if (!env.RAZORPAY_WEBHOOK_SECRET || !signature) return false;
  const expected = await hmacHex(env.RAZORPAY_WEBHOOK_SECRET, rawBody);
  return safeEqual(expected, signature);
}
