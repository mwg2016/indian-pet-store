/**
 * Normalize an Indian mobile number to E.164 (+91XXXXXXXXXX).
 * Accepts "98765 43210", "098765-43210", "+91 98765 43210", "919876543210".
 * Returns null for anything that is not a valid Indian mobile number.
 */
export function normalizePhone(input: string | null | undefined): string | null {
  if (!input) return null;
  const trimmed = String(input).trim();
  let digits = trimmed.replace(/[^\d]/g, "");
  if (trimmed.startsWith("+")) {
    if (!digits.startsWith("91")) return null; // store operates in India (+91) only
    digits = digits.slice(2);
  } else if (digits.length === 12 && digits.startsWith("91")) {
    digits = digits.slice(2);
  } else if (digits.length === 11 && digits.startsWith("0")) {
    digits = digits.slice(1);
  } else if (digits.length === 13 && digits.startsWith("091")) {
    digits = digits.slice(3);
  }
  if (!/^[6-9]\d{9}$/.test(digits)) return null;
  return `+91${digits}`;
}

/** +919876543210 → +91 98•••••210 */
export function maskPhone(e164: string | null | undefined): string | null {
  if (!e164) return null;
  const d = e164.replace(/^\+91/, "");
  if (d.length !== 10) return "•••";
  return `+91 ${d.slice(0, 2)}•••••${d.slice(7)}`;
}

/** WhatsApp Cloud API wants the number without "+". */
export function toWaId(e164: string): string {
  return e164.replace(/^\+/, "");
}

export function fromWaId(waId: string): string | null {
  return normalizePhone(`+${waId.replace(/^\+/, "")}`);
}
