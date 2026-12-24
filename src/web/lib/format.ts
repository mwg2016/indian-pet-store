/** Money is always integer paise on the wire. */
export function rupees(paise: number | null | undefined, opts: { decimals?: boolean } = {}): string {
  const v = (paise ?? 0) / 100;
  const decimals = opts.decimals ?? !Number.isInteger(v);
  return "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: decimals ? 2 : 0, maximumFractionDigits: decimals ? 2 : 0 });
}

export function toPaise(rupeesValue: string | number): number {
  const n = typeof rupeesValue === "number" ? rupeesValue : Number(String(rupeesValue).replace(/[₹,\s]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/** Display a UTC ISO timestamp in Asia/Kolkata. */
export function istDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
}

export function istDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
}

export function discountPercent(mrp: number, price: number): number {
  if (!mrp || price >= mrp) return 0;
  return Math.round(((mrp - price) / mrp) * 100);
}

export const ORDER_STATUS_LABEL: Record<string, string> = {
  pending_payment: "Awaiting payment",
  placed: "Placed",
  confirmed: "Confirmed",
  processing: "Packed",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  completed: "Completed",
  cancelled: "Cancelled",
  return_requested: "Return requested",
  returned: "Returned",
};

/** Pickup orders reuse out_for_delivery/delivered for "ready for pickup"/"collected". */
export function orderStatusLabel(status: string, fulfillment?: string | null): string {
  if (fulfillment === "pickup" && status === "out_for_delivery") return "Ready for pickup";
  if (fulfillment === "pickup" && status === "delivered") return "Collected";
  return ORDER_STATUS_LABEL[status] ?? status.replace(/_/g, " ");
}

export function newIdempotencyKey(prefix = "k"): string {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return `${prefix}-${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
}
