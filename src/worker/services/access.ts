import type { Env } from "../env";
import { all, first, pick, run } from "../lib/context";
import { randomDigits, randomToken, safeEqual, sha256Hex } from "../lib/crypto";
import { AppError, invalid } from "../lib/errors";
import { normalizePhone } from "../lib/phone";
import { addMinutes, nowIso } from "../lib/time";
import { sendOtp } from "./messaging";

/**
 * Customer access to private order history: WhatsApp OTP → short-lived verified session.
 * Orders are never revealed on a phone number alone. Responses are identical whether or not
 * the number has an account (no enumeration), and OTPs are only actually sent to known customers.
 */
const OTP_TTL_MIN = 10;
const MAX_PER_PHONE_15M = 3;
const MAX_PER_IP_1H = 10;
const MAX_ATTEMPTS = 5;

async function otpHash(env: Env, phone: string, code: string) {
  return sha256Hex(`${env.APP_SECRET}:otp:${phone}:${code}`);
}

export async function requestOtp(env: Env, rawPhone: string, ip: string | null) {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw invalid("Enter a valid 10-digit Indian mobile number");
  const since15 = addMinutes(nowIso(), -15);
  const since60 = addMinutes(nowIso(), -60);
  const [byPhone, byIp] = await Promise.all([
    first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM otp_codes WHERE phone_e164 = ? AND created_at >= ?", phone, since15),
    ip ? first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM otp_codes WHERE ip = ? AND created_at >= ?", ip, since60) : Promise.resolve({ n: 0 }),
  ]);
  if ((byPhone?.n ?? 0) >= MAX_PER_PHONE_15M || (byIp?.n ?? 0) >= MAX_PER_IP_1H) throw new AppError("RATE_LIMITED", "Too many codes requested. Please wait a few minutes.");
  const customer = await first<{ id: number }>(env.DB, "SELECT id FROM customers WHERE phone_e164 = ? AND status = 'active'", phone);
  const code = randomDigits(6);
  await run(env.DB, "INSERT INTO otp_codes (phone_e164, code_hash, expires_at, ip, created_at) VALUES (?,?,?,?,?)", phone, await otpHash(env, phone, code), addMinutes(nowIso(), OTP_TTL_MIN), ip, nowIso());
  let devCode: string | undefined;
  if (customer) {
    const r = await sendOtp(env, phone, code);
    // Outside production, surface the code when nothing real was sent (no template, or the mock provider).
    if (r.dev || env.WHATSAPP_PROVIDER === "mock") devCode = code;
  }
  return { sent: true, expires_in_minutes: OTP_TTL_MIN, ...(devCode && env.ENVIRONMENT !== "production" ? { dev_code: devCode } : {}) };
}

export async function verifyOtp(env: Env, rawPhone: string, code: string) {
  const phone = normalizePhone(rawPhone);
  if (!phone || !/^\d{6}$/.test(code)) throw invalid("Enter the 6-digit code");
  const row = await first<any>(env.DB, "SELECT * FROM otp_codes WHERE phone_e164 = ? AND consumed_at IS NULL AND expires_at > ? ORDER BY id DESC LIMIT 1", phone, nowIso());
  const fail = new AppError("UNAUTHORIZED", "Incorrect or expired code");
  if (!row) throw fail;
  if (row.attempts >= MAX_ATTEMPTS) throw new AppError("RATE_LIMITED", "Too many attempts. Request a new code.");
  await run(env.DB, "UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?", row.id);
  if (!safeEqual(row.code_hash, await otpHash(env, phone, code))) throw fail;
  const claimed = await run(env.DB, "UPDATE otp_codes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL", nowIso(), row.id);
  if (!claimed.meta.changes) throw fail;
  const customer = await first<{ id: number }>(env.DB, "SELECT id FROM customers WHERE phone_e164 = ? AND status = 'active'", phone);
  if (!customer) throw fail;
  await run(env.DB, "UPDATE customers SET phone_verified_at = ? WHERE id = ?", nowIso(), customer.id);
  const token = randomToken(32);
  const expires = addMinutes(nowIso(), 60 * 24 * 7);
  await run(env.DB, "INSERT INTO customer_sessions (id, customer_id, created_at, expires_at) VALUES (?,?,?,?)", await sha256Hex(token), customer.id, nowIso(), expires);
  return { token, expires_at: expires, customer_id: customer.id };
}

export async function customerFromSession(env: Env, token: string | undefined | null) {
  if (!token) return null;
  const s = await first<{ customer_id: number }>(env.DB, "SELECT customer_id FROM customer_sessions WHERE id = ? AND revoked_at IS NULL AND expires_at > ?", await sha256Hex(token), nowIso());
  if (!s) return null;
  return first<{ id: number; name: string; phone_e164: string; email: string | null }>(env.DB, "SELECT id, name, phone_e164, email FROM customers WHERE id = ? AND status = 'active'", s.customer_id);
}

export async function revokeCustomerSession(env: Env, token: string) {
  await run(env.DB, "UPDATE customer_sessions SET revoked_at = ? WHERE id = ?", nowIso(), await sha256Hex(token));
}

export async function customerOrderHistory(env: Env, customerId: number) {
  return all(
    env.DB,
    `SELECT order_number, status, payment_method, payment_status, total_paise, placed_at, delivered_at,
            ${pick(env.DB,
              "(SELECT group_concat(s, ', ') FROM (SELECT product_name || ' × ' || quantity AS s FROM order_items WHERE order_id = orders.id ORDER BY id))",
              "(SELECT string_agg(product_name || ' × ' || quantity, ', ' ORDER BY id) FROM order_items WHERE order_id = orders.id)")} AS items_summary
     FROM orders WHERE customer_id = ? ORDER BY id DESC LIMIT 50`,
    customerId,
  );
}
