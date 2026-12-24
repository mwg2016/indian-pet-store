/** Third-party scripts are loaded on demand (only on pages that need them). CSP allows these hosts. */
const loaded = new Map<string, Promise<void>>();

export function loadScript(src: string): Promise<void> {
  const hit = loaded.get(src);
  if (hit) return hit;
  const p = new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      loaded.delete(src);
      s.remove();
      reject(new Error("Could not load the payment/security widget. Check your connection and try again."));
    };
    document.head.appendChild(s);
  });
  loaded.set(src, p);
  return p;
}

// ── Razorpay Standard Checkout ──
export interface RazorpaySuccess {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

interface RazorpayOptions {
  key: string;
  amount: number;
  currency: string;
  order_id: string;
  name: string;
  description: string;
  prefill?: { name?: string; contact?: string; email?: string };
  notes?: Record<string, string>;
  theme?: { color?: string };
  handler: (r: RazorpaySuccess) => void;
  modal?: { ondismiss?: () => void; confirm_close?: boolean };
  retry?: { enabled: boolean; max_count?: number };
}

declare global {
  interface Window {
    Razorpay?: new (opts: RazorpayOptions) => { open: () => void; on: (ev: string, cb: (r: unknown) => void) => void };
    turnstile?: {
      render: (el: HTMLElement, opts: Record<string, unknown>) => string;
      reset: (id?: string) => void;
      remove: (id: string) => void;
    };
  }
}

export type RazorpayOutcome = { kind: "success"; response: RazorpaySuccess } | { kind: "dismissed" };

/** Opens Razorpay Checkout and resolves once: paid, closed, or failed. */
export async function openRazorpay(init: { key: string; amount: number; currency: string; order_id: string; name: string; description: string; prefill?: RazorpayOptions["prefill"]; notes?: Record<string, string> }): Promise<RazorpayOutcome> {
  await loadScript("https://checkout.razorpay.com/v1/checkout.js");
  if (!window.Razorpay) throw new Error("Payment window could not be opened");
  return new Promise<RazorpayOutcome>((resolve) => {
    let settled = false;
    const done = (o: RazorpayOutcome) => {
      if (!settled) {
        settled = true;
        resolve(o);
      }
    };
    const rzp = new window.Razorpay!({
      key: init.key,
      amount: init.amount,
      currency: init.currency,
      order_id: init.order_id,
      name: init.name,
      description: init.description,
      prefill: init.prefill,
      notes: init.notes,
      theme: { color: "#0f766e" },
      retry: { enabled: true, max_count: 3 },
      handler: (response) => done({ kind: "success", response }),
      modal: { confirm_close: true, ondismiss: () => done({ kind: "dismissed" }) },
    });
    // With retry enabled Razorpay shows the failure and lets the customer try again in the same
    // window, so a failed attempt is not final: we wait for success or dismissal.
    rzp.open();
  });
}
