import { storeApi } from "../lib/api";
import { openRazorpay, type RazorpayOutcome } from "./scripts";
import type { RazorpayInit } from "./types";

export const INDIAN_STATES = [
  "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", "Goa", "Gujarat", "Haryana", "Himachal Pradesh",
  "Jharkhand", "Karnataka", "Kerala", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha",
  "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal",
  "Andaman and Nicobar Islands", "Chandigarh", "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Jammu and Kashmir",
  "Ladakh", "Lakshadweep", "Puducherry",
];

/** Accepts 98765 43210, 098765..., +91 98765..., 91-98765... → "+919876543210" or null. */
export function normalizeIndianMobile(input: string): string | null {
  const t = input.trim();
  let d = t.replace(/\D/g, "");
  if (t.startsWith("+")) {
    if (!d.startsWith("91")) return null;
    d = d.slice(2);
  } else if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? `+91${d}` : null;
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Map server validation errors (zod issue paths or plain messages) onto form fields. */
export function fieldErrorsFrom(details: unknown, message: string): { fields: Record<string, string>; general: string | null } {
  const fields: Record<string, string> = {};
  const issues = (details as { issues?: { path: string; message: string }[] } | undefined)?.issues;
  if (Array.isArray(issues) && issues.length) {
    for (const i of issues) {
      const key = FIELD_BY_PATH[i.path] ?? null;
      if (key && !fields[key]) fields[key] = FRIENDLY[key] ?? i.message;
    }
    if (Object.keys(fields).length) return { fields, general: null };
  }
  const m = message.toLowerCase();
  if (m.includes("mobile") || m.includes("phone")) fields.phone = message;
  // Before the PIN code check: an address problem can mention a PIN code ("The address has PIN code …").
  else if (m.includes("delivery address")) fields.line1 = message;
  else if (m.includes("pin code") || m.includes("deliver to")) fields.pincode = message;
  else if (m.includes("email")) fields.email = message;
  return { fields, general: Object.keys(fields).length ? null : message };
}

/** Schema messages are developer-facing; customers see these instead. */
const FRIENDLY: Record<string, string> = {
  name: "Enter your full name",
  phone: "Enter a valid 10-digit Indian mobile number",
  email: "Enter a valid email or leave it blank",
  line1: "Enter house / flat number and street",
  city: "Enter your city",
  state: "Select your state",
  pincode: "Enter a valid 6-digit PIN code",
  note: "Keep the note under 500 characters",
};

/** Server field paths → checkout form fields (the design's form has one address line and one note). */
const FIELD_BY_PATH: Record<string, string> = {
  "customer.name": "name",
  "customer.phone": "phone",
  "customer.email": "email",
  "address.line1": "line1",
  "address.line2": "line1",
  "address.landmark": "note",
  "address.city": "city",
  "address.state": "state",
  "address.pincode": "pincode",
  address: "line1",
  customer_note: "note",
  coupon_code: "coupon",
};

export type PayResult = { kind: "paid" } | { kind: "pending"; message: string } | { kind: "dismissed" };

/** Open Razorpay for an order and verify the result server-side. */
export async function payOnline(orderNumber: string, init: RazorpayInit): Promise<PayResult> {
  const outcome: RazorpayOutcome = await openRazorpay(init);
  if (outcome.kind === "dismissed") return { kind: "dismissed" };
  try {
    await storeApi.post("/payments/razorpay/verify", {
      order_number: orderNumber,
      razorpay_order_id: outcome.response.razorpay_order_id,
      razorpay_payment_id: outcome.response.razorpay_payment_id,
      razorpay_signature: outcome.response.razorpay_signature,
    });
    return { kind: "paid" };
  } catch (e) {
    // The webhook/reconciliation will still confirm a genuine payment; the order page shows the latest state.
    return { kind: "pending", message: (e as Error).message || "We're confirming your payment." };
  }
}

export function withQuery(url: string, extra: Record<string, string>) {
  const [path, qs = ""] = url.split("?");
  const p = new URLSearchParams(qs);
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  return `${path}?${p}`;
}
